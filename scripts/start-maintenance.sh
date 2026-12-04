#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
cd -- "$(pwd -P)"
[[ $(id -u) == 0 && $PWD =~ ^/[a-zA-Z0-9_./-]+$ ]] || {
  printf '%s\n' '请以部署管理员运行，部署目录须为系统服务可使用的绝对路径。' >&2; exit 2;
}
[[ $# == 1 && $1 =~ ^[0-9]{4,5}$ && 10#$1 -ge 1024 && 10#$1 -le 65535 ]] || {
  printf '%s\n' '用法：bash scripts/start-maintenance.sh 回环端口' >&2; exit 2;
}
state=.local/server/deploy.env
[[ -f $state && ! -L $state ]] || exit 1
export MAINTENANCE_PORT=$((10#$1))
app_port=$(sed -n 's/^APP_PORT=//p' "$state")
[[ $MAINTENANCE_PORT != "$app_port" ]]
export APP_ORIGIN=$(sed -n 's/^APP_ORIGIN=//p' "$state")
[[ $APP_ORIGIN == https://* ]]
export DEPTFLOW_OPS_INSTANCE_ID=$(printf '%s' "$PWD" | sha256sum | cut -d ' ' -f 1)
grep -Fxq "DEPLOY_CHECKOUT_ID=$DEPTFLOW_OPS_INSTANCE_ID" "$state"
export DEPLOY_MAINTENANCE_IMAGE=$(sed -n 's/^DEPLOY_RELEASE_IMAGE=//p' "$state")
[[ $DEPLOY_MAINTENANCE_IMAGE =~ ^ghcr\.io/forcemind/deptflow@sha256:[0-9a-f]{64}$ ]] || {
  printf '%s\n' '独立维护入口需要包含该功能的固定生产镜像。' >&2; exit 2;
}
node_bin=$(command -v node)
flock_bin=$(command -v flock)
[[ $node_bin =~ ^/[a-zA-Z0-9_./-]+$ && $flock_bin =~ ^/[a-zA-Z0-9_./-]+$ ]]
"$node_bin" -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exitCode = major < 22 || (major === 22 && minor < 12) ? 1 : 0'
systemctl --version >/dev/null
export DEPLOY_OPS_DIR="$PWD/.local/ops"
export DEPLOY_MAINTENANCE_PROJECT="deptflow-maintenance-${DEPTFLOW_OPS_INSTANCE_ID:0:12}"
for path in policy public public/jobs progress app-inbox; do
  [[ ! -L "$DEPLOY_OPS_DIR/$path" ]] || exit 1
  install -d -g 1000 -m 2750 -- "$DEPLOY_OPS_DIR/$path"
done
chmod 2770 -- "$DEPLOY_OPS_DIR/app-inbox"

compose=(docker compose -f deploy/maintenance.compose.yaml)
container=$(docker ps -aq --no-trunc --filter "label=com.docker.compose.project=$DEPLOY_MAINTENANCE_PROJECT")
if [[ -n $container ]]; then
  [[ $container =~ ^[a-f0-9]{64}$ ]]
  [[ $(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$container") == "$PWD" ]]
  [[ $(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$container") == "$PWD/deploy/maintenance.compose.yaml" ]]
fi
"${compose[@]}" up -d --no-build --wait --wait-timeout 30

unit="$DEPLOY_MAINTENANCE_PROJECT-worker"
unit_directory=/etc/systemd/system
temporary=$(mktemp -d)
trap 'rm -f -- "$temporary/$unit.service" "$temporary/$unit.timer"; rmdir -- "$temporary"' EXIT
cat > "$temporary/$unit.service" <<EOF
[Unit]
Description=DeptFlow maintenance worker
After=docker.service

[Service]
Type=oneshot
WorkingDirectory=$PWD
ExecStart=$flock_bin -n -E 0 $DEPLOY_OPS_DIR/worker.lock $node_bin $PWD/scripts/ops-worker.mjs
TimeoutStartSec=17min
KillMode=control-group
UMask=0027
EOF
cat > "$temporary/$unit.timer" <<EOF
[Unit]
Description=Run the DeptFlow maintenance worker

[Timer]
OnBootSec=10s
OnUnitInactiveSec=5s
AccuracySec=1s

[Install]
WantedBy=timers.target
EOF
install -m 0644 -- "$temporary/$unit.service" "$temporary/$unit.timer" "$unit_directory/"
systemctl daemon-reload
systemctl enable --now "$unit.timer"
printf 'DeptFlow 维护入口已启动，回环上游为 http://127.0.0.1:%s\n' "$MAINTENANCE_PORT"
