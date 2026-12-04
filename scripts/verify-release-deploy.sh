#!/usr/bin/env bash
# Runs only on an isolated GitHub Actions Docker host.
set -euo pipefail
mode=$1
image=$2
checkout=$GITHUB_WORKSPACE
target="$RUNNER_TEMP/deptflow-release"
state="$target/.local/server/deploy.env"
compose=(docker compose --project-directory "$target" --env-file "$state" -f "$target/compose.yaml")
deploy_flags=()
smoke_flags=(--https-proxy)
runner_path=$PATH
previous_version=0.7.3
previous_image_revision=a158ceff47f457daf98c3e528e0b54b75c354a8c
previous_public_image=ghcr.io/forcemind/deptflow@sha256:444b147d421653ef111ae6351e8f6565adbeb165c9345f547a327c7ccfdef02b

export ADMIN_EMAIL=release-admin@example.test ADMIN_NAME='发布验收' ORGANIZATION_NAME='镜像验收'
export ACCOUNT_PASSWORD
ACCOUNT_PASSWORD=$(openssl rand -hex 24)
printf '::add-mask::%s\n' "$ACCOUNT_PASSWORD"

state_signature() {
  grep -E '^(APP_ORIGIN|DEPLOY_PROJECT|POSTGRES_PASSWORD|MIGRATION_PASSWORD|APP_PASSWORD|ADMIN_EMAIL_B64|ORGANIZATION_NAME_B64)=' "$state" |
    LC_ALL=C sort | sha256sum
}
volume_name() {
  docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' "$1"
}
database_identity() {
  docker exec "$1" psql -XAt -U deptflow_admin -d deptflow -c \
    'SELECT id,email FROM app_users ORDER BY id; SELECT id,name FROM organizations ORDER BY id;'
}

prepare_legacy_upgrade() {
  local revision=$1 previous=1b3c2e08c5bbc514006003713ee1b83302944694 commit
  export APP_ORIGIN=http://127.0.0.1:3000
  deploy_flags=(--ci-loopback)
  smoke_flags=()
  for commit in "$previous" "$revision"; do
    git -C "$checkout" cat-file -e "$commit^{commit}" 2>/dev/null || git -C "$checkout" fetch --no-tags origin "$commit"
  done
  git -C "$checkout" worktree add --detach "$target" "$previous"
  # Build only the historical fixture on the Actions runner, before the upgrade.
  env PATH="$runner_path" bash "$target/scripts/deploy.sh" --ci-loopback
  env PATH="$runner_path" node "$target/scripts/deploy-smoke.mjs"
  old_state=$(state_signature)
  old_db=$("${compose[@]}" ps -q db)
  old_volume=$(volume_name "$old_db")
  old_data=$(database_identity "$old_db")
  [[ -n $old_volume && -n $old_data ]]
  old_backend=$(docker network inspect -f '{{.Id}}' deptflow_backend)
  old_frontend=$(docker network inspect -f '{{.Id}}' deptflow_frontend)
  git -C "$target" checkout --detach "$revision"
}

upgrade_legacy_install() {
  env -u ACCOUNT_PASSWORD bash "$target/scripts/deploy.sh" --image "$image" "${deploy_flags[@]}"
  [[ $(state_signature) == "$old_state" ]]
  grep -Fxq 'APP_PORT=3000' "$state"
  local updated_db
  updated_db=$("${compose[@]}" ps -q db)
  [[ $(volume_name "$updated_db") == "$old_volume" ]]
  [[ $(database_identity "$updated_db") == "$old_data" ]]
  [[ $(docker network inspect -f '{{.Id}}' deptflow_backend) == "$old_backend" ]]
  [[ $(docker network inspect -f '{{.Id}}' deptflow_frontend) == "$old_frontend" ]]
}

deployment_state_digest() {
  sed '/^DEPLOY_RELEASE_IMAGE=/d' "$state" | LC_ALL=C sort | sha256sum
}

upgrade_data_digest() {
  docker exec "$1" psql -XAt -v ON_ERROR_STOP=1 -U deptflow_admin -d "$2" -c "SELECT md5(concat_ws('|',
    (SELECT jsonb_agg(to_jsonb(u) ORDER BY id) FROM app_users u),
    (SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM organizations o),
    (SELECT jsonb_agg(to_jsonb(m) ORDER BY organization_id,user_id) FROM org_members m),
    (SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM report_revisions r),
    (SELECT jsonb_agg(to_jsonb(r) ORDER BY report_id) FROM report_reviews r),
    (SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM report_summaries s),
    (SELECT jsonb_agg(to_jsonb(f) ORDER BY summary_id,report_id) FROM report_summary_sources f),
    (SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM report_ai_policies p),
    (SELECT jsonb_agg(to_jsonb(c) ORDER BY organization_id,revision) FROM organization_ai_settings c),
    (SELECT jsonb_agg(to_jsonb(k) ORDER BY organization_id) FROM organization_ai_secrets k)))"
}

verify_upgrade_recovery() (
  cd -- "$target"
  umask 077
  local container=$1 project env_file backup restored=deptflow_upgrade_restore
  project=$(sed -n 's/^DEPLOY_PROJECT=//p' "$state")
  env_file=$state
  source scripts/deploy-ops.sh
  mkdir -p -- "$ops_dir/backups"
  DEPTFLOW_OPS_JOB_ID=$(openssl rand -hex 32)
  DEPTFLOW_OPS_EXPECTED_SHA=$previous_image_revision
  ops_save_recovery_point
  backup="$ops_dir/backups/$DEPTFLOW_OPS_JOB_ID"
  cmp -s "$backup/deploy.env" "$state"
  grep -Fxq -- "$previous_image_revision" "$backup/source.sha"
  (cd -- "$backup" && sha256sum --status -c SHA256SUMS)
  docker exec "$container" createdb -U deptflow_admin "$restored"
  docker exec -i "$container" pg_restore --exit-on-error -U deptflow_admin -d "$restored" < "$backup/database.dump"
  [[ $(upgrade_data_digest "$container" "$restored") == "$(upgrade_data_digest "$container" deptflow)" ]]
  docker exec "$container" dropdb -U deptflow_admin "$restored"
)

deploy_local_candidate() {
  # Run the candidate's production configuration, migration and startup scripts
  # against the historical stack. Only the image reference is local to this CI host.
  local checkout_identity
  checkout_identity=$(sed -n 's/^DEPLOY_CHECKOUT_ID=//p' "$state")
  docker run --rm --user "$(id -u):$(id -g)" \
    --mount "type=bind,src=$target/.local/server,dst=/state" \
    -e "DEPLOY_CHECKOUT_ID=$checkout_identity" -e "DEPLOY_RELEASE_IMAGE=$image" \
    "$image" node scripts/deploy-config.mjs
  "${compose[@]}" up -d --wait --wait-timeout 180 db
  "${compose[@]}" run --rm -T migrate
  env -u ACCOUNT_PASSWORD "${compose[@]}" run --rm -T bootstrap
  "${compose[@]}" up -d --wait --wait-timeout 240 app
}

verify_public_upgrade() (
  local key_mode=$1 next_revision next_version installer
  local old_app old_db old_volume old_port old_state old_networks old_data key='' diagnostics='' public_key_hash=''
  local policy
  local step updated_app updated_db image_id digests snapshot upgraded_state=''
  if [[ $mode == public ]]; then
    installer=$RELEASE_ENTRY
    next_revision=$(sed -n 's/^readonly default_revision=//p' "$installer")
  else
    installer="$checkout/install-online.sh"
    next_revision=$GITHUB_SHA
  fi
  target="$RUNNER_TEMP/deptflow-public-upgrade-$key_mode"
  state="$target/.local/server/deploy.env"
  compose=(docker compose --project-directory "$target" --env-file "$state" -f "$target/compose.yaml" -f "$target/compose-owned.yaml")
  export APP_ORIGIN="https://deptflow-upgrade-$key_mode.example.test"
  snapshot="$RUNNER_TEMP/deptflow-upgrade-$key_mode.json"
  bash <(cat "$installer") --directory "$target" --revision "$previous_image_revision" --image "$previous_public_image"
  [[ $("${compose[@]}" exec -T app node -p "require('./package.json').version") == "$previous_version" ]]
  old_app=$("${compose[@]}" ps -q app)
  [[ $(docker inspect -f '{{.Config.Image}}' "$old_app") == "$previous_public_image" ]]
  old_db=$("${compose[@]}" ps -q db)
  old_volume=$(volume_name "$old_db")
  old_port=$(sed -n 's/^APP_PORT=//p' "$state")
  old_state=$(deployment_state_digest)
  old_networks=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{println .NetworkID}}{{end}}' "$old_app" | LC_ALL=C sort)
  [[ -n $old_volume && $old_port =~ ^[0-9]+$ && $old_port != 3000 && -n $old_networks ]]
  [[ $(docker port "$old_app" 3000/tcp) == "127.0.0.1:$old_port" ]]
  policy="$target/.local/ops/policy"
  if [[ $key_mode == enabled ]]; then
    key=$(bash "$target/scripts/maintenance-key.sh" generate)
    diagnostics=$(bash "$target/scripts/maintenance-key.sh" generate diagnostics)
    printf '::add-mask::%s\n' "$key" "$diagnostics"
    public_key_hash=$(sha256sum "$policy/maintenance-key.pem" "$policy/diagnostics-key.pem")
  fi
  "${compose[@]}" run --rm -T -e ACCOUNT_PASSWORD bootstrap node scripts/account.mjs bootstrap \
    --email release-foreign-admin@example.test --name '隔离验收管理员' --organization '隔离验收组织'
  DEPTFLOW_UPGRADE_KEY="$key" DEPTFLOW_UPGRADE_DIAGNOSTICS_KEY="$diagnostics" \
    node "$checkout/scripts/verify-upgrade-data.mjs" seed "$state" "$snapshot" "$previous_version"
  old_data=$(upgrade_data_digest "$old_db" deptflow)
  [[ $old_data =~ ^[0-9a-f]{32}$ ]]
  verify_upgrade_recovery "$old_db"

  if [[ $mode == candidate ]]; then
    git -C "$target" fetch --no-tags "$checkout" "$next_revision"
    git -C "$target" checkout --detach "$next_revision"
  fi
  for step in upgrade repeat; do
    if [[ $mode == candidate ]]; then
      deploy_local_candidate
    else
      (cd -- "$target" && env -u ACCOUNT_PASSWORD bash <(cat "$installer"))
    fi
    updated_app=$("${compose[@]}" ps -q app)
    updated_db=$("${compose[@]}" ps -q db)
    image_id=$(docker inspect -f '{{.Image}}' "$updated_app")
    [[ $(docker inspect -f '{{.Config.Image}}' "$updated_app") == "$image" ]]
    [[ $(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image_id") == "$next_revision" ]]
    if [[ $mode == public ]]; then
      digests=$(docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$image_id")
      printf '%s\n' "$digests" | grep -Fxq -- "$image"
    fi
    [[ $(git -C "$target" rev-parse HEAD) == "$next_revision" ]]
    next_version=$(cd -- "$target" && node -p "require('./package.json').version")
    [[ $("${compose[@]}" exec -T app node -p "require('./package.json').version") == "$next_version" ]]
    [[ $(deployment_state_digest) == "$old_state" ]]
    grep -Fxq "DEPLOY_RELEASE_IMAGE=$image" "$state"
    [[ -z $upgraded_state || $(sha256sum "$state") == "$upgraded_state" ]]
    upgraded_state=$(sha256sum "$state")
    [[ $(volume_name "$updated_db") == "$old_volume" ]]
    [[ $(upgrade_data_digest "$updated_db" deptflow) == "$old_data" ]]
    [[ $(docker inspect -f '{{range .NetworkSettings.Networks}}{{println .NetworkID}}{{end}}' "$updated_app" | LC_ALL=C sort) == "$old_networks" ]]
    [[ $(docker port "$updated_app" 3000/tcp) == "127.0.0.1:$old_port" ]]
    [[ $(docker inspect -f '{{len .HostConfig.PortBindings}}' "$updated_db") == 0 ]]
    [[ $(docker inspect -f '{{.State.Running}}' "$neighbor") == true ]]
    curl -fsS http://127.0.0.1:3000/ | grep -Fxq neighbor-online
    if [[ $key_mode == enabled ]]; then
      [[ $(sha256sum "$policy/maintenance-key.pem" "$policy/diagnostics-key.pem") == "$public_key_hash" ]]
    else
      [[ ! -e $policy/maintenance-key.pem && ! -e $policy/diagnostics-key.pem ]]
    fi
    DEPTFLOW_UPGRADE_KEY="$key" DEPTFLOW_UPGRADE_DIAGNOSTICS_KEY="$diagnostics" \
      node "$checkout/scripts/verify-upgrade-data.mjs" "$step" "$state" "$snapshot" "$next_version"
  done
  "${compose[@]}" exec -T app node scripts/deploy-verify.mjs
  printf 'PASS %s upgrade %s -> %s and repeat with maintenance %s: two tenants, report history, AI policy, recovery, volume, networks and loopback\n' \
    "$mode" "$previous_version" "$next_version" "$key_mode"
)

if [[ $mode == upgrade ]]; then
  prepare_legacy_upgrade "$GITHUB_SHA"
elif [[ $mode == candidate ]]; then
  [[ ${GITHUB_ACTIONS:-} == true && $image == "deptflow-upgrade-candidate:$GITHUB_SHA" ]]
  neighbor=${NEIGHBOR_CONTAINER:?}
else
  export APP_ORIGIN=https://deptflow-release.example.test
  neighbor=$(docker run -d -p 127.0.0.1:3000:3000 node:22-bookworm-slim node -e \
    'require("node:http").createServer((_,response)=>response.end("neighbor-online")).listen(3000,"0.0.0.0")')
fi

real_docker=$(command -v docker)
mkdir "$RUNNER_TEMP/deptflow-docker-guard"
printf '%s\n' "$real_docker" > "$RUNNER_TEMP/deptflow-docker-guard/real-docker"
cat > "$RUNNER_TEMP/deptflow-docker-guard/docker" <<'GUARD'
#!/usr/bin/env bash
set -euo pipefail
if [[ $1 == build || $1 == buildx || ( $1 == compose && " $* " == *' build '* ) ]]; then
  printf '%s\n' 'Image deployment attempted to build on the target host.' >&2
  exit 1
fi
if [[ $1 == pull && ${DEPTFLOW_TEST_BLOCK_PULL:-0} == 1 ]]; then
  printf '%s\n' 'Image deployment attempted to pull again despite the cached digest.' >&2
  exit 1
fi
if [[ $1 == pull && ${DEPTFLOW_TEST_FAIL_DIGEST_PULL:-0} == 1 && $2 == *@sha256:* ]]; then
  printf '%s\n' 'Fixture: digest endpoint unavailable.' >&2
  exit 1
fi
# The deployment diagnostic deliberately drops nonessential environment variables.
IFS= read -r real_docker < "$(dirname -- "${BASH_SOURCE[0]}")/real-docker"
exec "$real_docker" "$@"
GUARD
chmod +x "$RUNNER_TEMP/deptflow-docker-guard/docker"
export PATH="$RUNNER_TEMP/deptflow-docker-guard:$PATH"

if [[ $mode == upgrade ]]; then
  upgrade_legacy_install
elif [[ $mode == candidate ]]; then
  verify_public_upgrade disabled
  verify_public_upgrade enabled
  exit 0
elif [[ $mode == public ]]; then
  first_log="$RUNNER_TEMP/deptflow-interrupted-install.log"
  if ACCOUNT_PASSWORD=short DEPTFLOW_TEST_FAIL_DIGEST_PULL=1 bash <(cat "$RELEASE_ENTRY") \
      --directory "$target" > "$first_log" 2>&1; then
    printf '%s\n' 'Installation unexpectedly accepted a short initial password.' >&2
    exit 1
  fi
  if ! grep -Fq '尝试按提交标签取得镜像' "$first_log" || ! grep -Fq '口令至少 12 个字符' "$first_log"; then
    cat "$first_log" >&2
    exit 1
  fi
  first_state=$(state_signature)
  DEPTFLOW_TEST_BLOCK_PULL=1 python3 "$checkout/scripts/verify-password-tty.py" "$RELEASE_ENTRY" --directory "$target"
  [[ $(state_signature) == "$first_state" ]]
else
  python3 "$checkout/scripts/verify-password-tty.py" "$checkout/install-online.sh" --directory "$target" \
    --revision "$GITHUB_SHA" --image "$image"
fi

node "$target/scripts/deploy-smoke.mjs" "${smoke_flags[@]}"
active_state=$(sha256sum "$state")
if [[ $mode == public ]]; then
  env -u ACCOUNT_PASSWORD DEPTFLOW_TEST_BLOCK_PULL=1 bash <(cat "$RELEASE_ENTRY") --directory "$target"
else
  env -u ACCOUNT_PASSWORD bash "$target/scripts/deploy.sh" "${deploy_flags[@]}"
fi
[[ $(sha256sum "$state") == "$active_state" ]]
grep -Fxq "DEPLOY_RELEASE_IMAGE=$image" "$state"
app=$("${compose[@]}" ps -q app)
db=$("${compose[@]}" ps -q db)
port=$(sed -n 's/^APP_PORT=//p' "$state")
[[ $(docker inspect -f '{{.Config.Image}}' "$app") == "$image" ]]
[[ $(docker port "$app" 3000/tcp) == "127.0.0.1:$port" ]]
[[ $(docker inspect -f '{{len .HostConfig.PortBindings}}' "$db") == 0 ]]
if [[ $mode != upgrade ]]; then
  [[ $port != 3000 && $(docker inspect -f '{{.State.Running}}' "$neighbor") == true ]]
  curl -fsS http://127.0.0.1:3000/ | grep -Fxq neighbor-online
fi
node "$target/scripts/deploy-smoke.mjs" "${smoke_flags[@]}"
"${compose[@]}" exec -T app node scripts/deploy-verify.mjs

if [[ $mode == public ]]; then
  verify_public_upgrade disabled
  verify_public_upgrade enabled
  next_revision=$(sed -n 's/^readonly default_revision=//p' "$RELEASE_ENTRY")
  # The other public fixtures were checked while the neighboring service occupied
  # port 3000. Free only that disposable container for the historical fixture.
  docker rm -f "$neighbor" >/dev/null
  target="$RUNNER_TEMP/deptflow-legacy-recheck"
  state="$target/.local/server/deploy.env"
  compose=(docker compose --project-directory "$target" --env-file "$state" -f "$target/compose.yaml")
  prepare_legacy_upgrade "$next_revision"
  upgrade_legacy_install
  node "$target/scripts/deploy-smoke.mjs"
  "${compose[@]}" exec -T app node scripts/deploy-verify.mjs
  [[ $(docker port "$("${compose[@]}" ps -q app)" 3000/tcp) == '127.0.0.1:3000' ]]
  printf '%s\n' 'PASS historical source deployment upgraded to the public fixed digest without a server build'
fi
