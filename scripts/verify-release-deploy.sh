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

if [[ $mode == upgrade ]]; then
  prepare_legacy_upgrade "$GITHUB_SHA"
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
  # Exercise the path used by existing public image installs. This uses a separate
  # checkout and database from the interrupted fresh-install fixture above.
  previous_version=0.7.0
  previous_revision=aa4a433a6a6be4f82f7f6f4450d820f298dd7f32
  previous_image=ghcr.io/forcemind/deptflow@sha256:faa71278e1dcc97485709e5601db1bbe7817b10b137e1aa8d6f573b2893c80b0
  next_revision=$(sed -n 's/^readonly default_revision=//p' "$RELEASE_ENTRY")
  next_version=$(cd "$checkout" && node -p "require('./package.json').version")
  target="$RUNNER_TEMP/deptflow-public-upgrade"
  state="$target/.local/server/deploy.env"
  compose=(docker compose --project-directory "$target" --env-file "$state" -f "$target/compose.yaml")
  export APP_ORIGIN=https://deptflow-upgrade.example.test
  bash <(cat "$RELEASE_ENTRY") --directory "$target" --revision "$previous_revision" --image "$previous_image"
  node "$target/scripts/deploy-smoke.mjs" --https-proxy
  [[ $("${compose[@]}" exec -T app node -p "require('./package.json').version") == "$previous_version" ]]
  old_app=$("${compose[@]}" ps -q app)
  [[ $(docker inspect -f '{{.Config.Image}}' "$old_app") == "$previous_image" ]]
  old_db=$("${compose[@]}" ps -q db)
  old_volume=$(volume_name "$old_db")
  old_port=$(sed -n 's/^APP_PORT=//p' "$state")
  old_state=$(sed '/^DEPLOY_RELEASE_IMAGE=/d' "$state" | LC_ALL=C sort | sha256sum)
  old_networks=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{println .NetworkID}}{{end}}' "$old_app" | LC_ALL=C sort)
  [[ -n $old_volume && -n $old_port && -n $old_networks ]]

  docker exec -i "$old_db" psql -X -v ON_ERROR_STOP=1 -U deptflow_admin -d deptflow <<'SQL'
WITH space AS (
  INSERT INTO workspaces (id,organization_id,name,description,created_by,updated_by)
  SELECT '965ca623-5b5c-4ef5-98ff-75844b229e96',organization_id,'旧版升级验收空间','升级保留这条记录',user_id,user_id
  FROM org_members WHERE role='admin' RETURNING id,organization_id,created_by
)
INSERT INTO report_revisions (id,organization_id,workspace_id,week_start,author_id,author_name,version,body)
SELECT 'd6b06fa6-7de3-4b6d-8053-60c4c0efb4fb',organization_id,id,'2026-11-30',created_by,'验收成员',1,'旧版升级验收合成周报原文' FROM space;
SQL
  business_snapshot() {
    docker exec "$1" psql -XAt -v ON_ERROR_STOP=1 -U deptflow_admin -d deptflow -c \
      "SELECT row_to_json(w)::text FROM workspaces w WHERE id='965ca623-5b5c-4ef5-98ff-75844b229e96';
       SELECT row_to_json(r)::text FROM report_revisions r WHERE id='d6b06fa6-7de3-4b6d-8053-60c4c0efb4fb';"
  }
  old_data=$(database_identity "$old_db")
  old_business=$(business_snapshot "$old_db")
  [[ $old_business == *'旧版升级验收合成周报原文'* ]]

  (cd "$target" && env -u ACCOUNT_PASSWORD bash <(cat "$RELEASE_ENTRY"))
  updated_app=$("${compose[@]}" ps -q app)
  updated_db=$("${compose[@]}" ps -q db)
  image_id=$(docker inspect -f '{{.Image}}' "$updated_app")
  digests=$(docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$image_id")
  [[ $(docker inspect -f '{{.Config.Image}}' "$updated_app") == "$image" ]]
  printf '%s\n' "$digests" | grep -Fxq -- "$image"
  [[ $(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image_id") == "$next_revision" ]]
  [[ $(git -C "$target" rev-parse HEAD) == "$next_revision" ]]
  [[ $("${compose[@]}" exec -T app node -p "require('./package.json').version") == "$next_version" ]]
  [[ $(sed '/^DEPLOY_RELEASE_IMAGE=/d' "$state" | LC_ALL=C sort | sha256sum) == "$old_state" ]]
  [[ $(volume_name "$updated_db") == "$old_volume" ]]
  [[ $(database_identity "$updated_db") == "$old_data" && $(business_snapshot "$updated_db") == "$old_business" ]]
  [[ $(docker inspect -f '{{range .NetworkSettings.Networks}}{{println .NetworkID}}{{end}}' "$updated_app" | LC_ALL=C sort) == "$old_networks" ]]
  [[ $(docker port "$updated_app" 3000/tcp) == "127.0.0.1:$old_port" ]]
  [[ $(docker inspect -f '{{len .HostConfig.PortBindings}}' "$updated_db") == 0 ]]
  curl -fsS http://127.0.0.1:3000/ | grep -Fxq neighbor-online
  node "$target/scripts/deploy-smoke.mjs" --https-proxy
  "${compose[@]}" exec -T app node scripts/deploy-verify.mjs
  printf 'PASS public installer %s -> %s: exact image, old login and business records, deployment settings, original volume, networks and loopback port\n' "$previous_version" "$next_version"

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
