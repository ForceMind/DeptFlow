#!/usr/bin/env bash
# Runs on a disposable Actions runner, with a real systemd and Docker.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && -n ${ACCOUNT_PASSWORD:-} ]]
checkout=$GITHUB_WORKSPACE
target="$RUNNER_TEMP/deptflow-bootstrap-upgrade"
state="$target/.local/server/deploy.env"
snapshot="$RUNNER_TEMP/deptflow-bootstrap-upgrade.json"
bundle="$RUNNER_TEMP/deptflow-enable-upgrade-074.sh"
export APP_ORIGIN=https://deptflow-bootstrap.example.test
bash "$checkout/install-online.sh" --directory "$target" \
  --revision a158ceff47f457daf98c3e528e0b54b75c354a8c \
  --image ghcr.io/forcemind/deptflow@sha256:444b147d421653ef111ae6351e8f6565adbeb165c9345f547a327c7ccfdef02b
key=$(bash "$target/scripts/maintenance-key.sh" generate)
diagnostics=$(bash "$target/scripts/maintenance-key.sh" generate diagnostics)
printf '::add-mask::%s\n' "$key" "$diagnostics"
compose=(docker compose --project-directory "$target" --env-file "$state" -f "$target/compose.yaml" -f "$target/compose-owned.yaml")
"${compose[@]}" run --rm -T -e ACCOUNT_PASSWORD bootstrap node scripts/account.mjs bootstrap \
  --email release-foreign-admin@example.test --name '隔离验收管理员' --organization '隔离验收组织'
export DEPTFLOW_UPGRADE_KEY=$key DEPTFLOW_UPGRADE_DIAGNOSTICS_KEY=$diagnostics
node "$checkout/scripts/verify-upgrade-data.mjs" seed "$state" "$snapshot" 0.7.3

# Emulate the root-owned deployed checkout on the user host.
sudo chown -R root:root -- "$target"
id=$(sudo sed -n 's/^DEPLOY_CHECKOUT_ID=//p' "$state")
[[ $id =~ ^[a-f0-9]{64}$ ]]
unit="deptflow-maintenance-${id:0:12}-worker"
trap 'sudo systemctl disable --now "$unit.timer" >/dev/null 2>&1 || true' EXIT
curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 --max-time 30 \
  "https://cdn.jsdelivr.net/gh/ForceMind/DeptFlow@${GITHUB_SHA:0:7}/scripts/enable-upgrade-074.sh" -o "$bundle"
cmp "$checkout/scripts/enable-upgrade-074.sh" "$bundle"
before=$(sudo sha256sum "$target/.local/ops/policy/maintenance-key.pem" "$target/.local/ops/policy/diagnostics-key.pem" "$state")
untrusted_bin="$RUNNER_TEMP/nvm-fixture/versions/node/v24.19.0/bin"
probe="$RUNNER_TEMP/deptflow-node-probe-ran"
mkdir -p -- "$untrusted_bin"
cat > "$untrusted_bin/node" <<'NODE_FIXTURE'
#!/usr/bin/env bash
printf 'executed\n' > "$DEPTFLOW_NODE_TRUST_PROBE"
NODE_FIXTURE
chmod 0755 -- "$untrusted_bin/node"
sudo env PATH="$untrusted_bin:/usr/sbin:/usr/bin:/sbin:/bin" DEPTFLOW_NODE_TRUST_PROBE="$probe" bash "$bundle" "$target"
[[ ! -e $probe ]]
sudo test -x "$target/.local/ops/owner/node"
signing_hash=$(sudo sha256sum "$target/.local/ops/owner/release-signing-key.pem")
sudo env PATH=/usr/sbin:/usr/bin:/sbin:/bin bash "$bundle" "$target"
[[ $(sudo sha256sum "$target/.local/ops/owner/release-signing-key.pem") == "$signing_hash" ]]
[[ $(sudo sha256sum "$target/.local/ops/policy/maintenance-key.pem" "$target/.local/ops/policy/diagnostics-key.pem" "$state") == "$before" ]]
sudo systemctl is-active --quiet "$unit.timer"
[[ $(sudo stat -c %a "$target/.local/ops/owner/release-signing-key.pem") == 600 ]]
old_config=$(sudo sed '/^DEPLOY_RELEASE_IMAGE=/d' "$state" | LC_ALL=C sort | sha256sum)
sudo env ACCOUNT_PASSWORD="$ACCOUNT_PASSWORD" DEPTFLOW_UPGRADE_KEY="$key" DEPTFLOW_UPGRADE_DIAGNOSTICS_KEY="$diagnostics" \
  "$(command -v node)" "$checkout/scripts/verify-upgrade-data.mjs" remote-upgrade "$state" "$snapshot" 0.7.3
sudo env ACCOUNT_PASSWORD="$ACCOUNT_PASSWORD" DEPTFLOW_UPGRADE_KEY="$key" DEPTFLOW_UPGRADE_DIAGNOSTICS_KEY="$diagnostics" \
  "$(command -v node)" "$checkout/scripts/verify-upgrade-data.mjs" repeat "$state" "$snapshot" 0.7.4
[[ $(sudo sed '/^DEPLOY_RELEASE_IMAGE=/d' "$state" | LC_ALL=C sort | sha256sum) == "$old_config" ]]
