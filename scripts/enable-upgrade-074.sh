#!/usr/bin/env bash
set -euo pipefail
umask 077

readonly old_sha=a158ceff47f457daf98c3e528e0b54b75c354a8c
readonly old_image=ghcr.io/forcemind/deptflow@sha256:444b147d421653ef111ae6351e8f6565adbeb165c9345f547a327c7ccfdef02b
readonly target_sha=0df2e59a9d22550c3e37c41174db0836ce4d4572
readonly target_digest=sha256:00a59ee2221939fab9354781086816a6d01324e860dd43fb82668ec304bbdc81
readonly repo=https://github.com/ForceMind/DeptFlow.git
fail() { printf 'DeptFlow: %s\n' "$*" >&2; exit 1; }
[[ $(id -u) == 0 ]] || fail '请以 DeptFlow 的宿主机部署管理员运行。'
(( $# <= 1 )) || fail '最多接受一个本地部署目录。'
directory=${1:-$HOME/deptflow}
if [[ $# == 0 ]] && git rev-parse --show-toplevel >/dev/null 2>&1; then
  candidate=$(git rev-parse --show-toplevel)
  [[ ! -f $candidate/.local/server/deploy.env ]] || directory=$candidate
fi
cd -- "$directory" || fail '找不到原部署目录。'
cd -- "$(pwd -P)"
[[ $PWD =~ ^/[a-zA-Z0-9_./-]+$ && $PWD != / ]] || fail '部署目录路径不能写入 systemd 服务。'
trap 'printf "DeptFlow: 初始化失败，检查上方错误后可重跑。\n" >&2' ERR

trusted() {
  local node=$1 mode
  [[ -e $node && ! -L $node && $(stat -c %u -- "$node") == 0 ]] || fail "需要宿主管理员所有的常规路径：$node"
  mode=$(stat -c %a -- "$node")
  (( (8#$mode & 0022) == 0 )) || fail "路径对普通用户可写：$node"
}

for path in . .git .local .local/server .local/server/deploy.env scripts scripts/ops-worker.mjs install-online.sh; do
  trusted "$path"
done
origin=$(git config --get remote.origin.url)
[[ $origin == "$repo" || $origin == "${repo%.git}" ]] || fail '已有仓库不是 DeptFlow 固定来源。'
[[ $(git branch --show-current) == dev && $(git rev-parse HEAD) == "$old_sha" &&
   -z $(git status --porcelain --untracked-files=normal) ]] || fail '需要干净的正式 0.7.3 部署 checkout。'
state="$PWD/.local/server/deploy.env"
id=$(printf '%s' "$PWD" | sha256sum | cut -d ' ' -f 1)
grep -Fxq "DEPLOY_CHECKOUT_ID=$id" "$state" || fail '部署身份不匹配。'
grep -Fxq "DEPLOY_RELEASE_IMAGE=$old_image" "$state" || fail '运行配置并非正式 0.7.3 固定镜像。'
project=$(sed -n 's/^DEPLOY_PROJECT=//p' "$state")
port=$(sed -n 's/^APP_PORT=//p' "$state")
[[ $project =~ ^[a-z0-9][a-z0-9_-]*$ && $port =~ ^[0-9]{4,5}$ ]] || fail '已有 Compose 项目或回环端口无效。'
container=$(docker ps -q --no-trunc --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=app")
[[ $container =~ ^[a-f0-9]{64}$ ]] || fail '找不到唯一运行的 DeptFlow 容器。'
[[ $(docker inspect -f '{{index .Config.Labels "io.deptflow.checkout"}}' "$container") == "$id" &&
   $(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$container") == "$PWD" &&
   $(docker inspect -f '{{.Config.Image}}' "$container") == "$old_image" &&
   $(docker port "$container" 3000/tcp) == "127.0.0.1:$port" ]] || fail '运行容器、镜像或端口与保存的配置不一致。'
image_id=$(docker inspect -f '{{.Image}}' "$container")
[[ $image_id =~ ^sha256:[a-f0-9]{64}$ &&
   $(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image_id") == "$old_sha" ]] ||
  fail '现有应用镜像的源码标识不一致。'
docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$image_id" |
  grep -Fxq -- "$old_image" || fail '本机镜像摘要不符。'

ops="$PWD/.local/ops"
if [[ ! -e $ops ]]; then mkdir -m 0755 -- "$ops"; fi
trusted "$ops"
for path in bootstrap.lock worker.lock; do
  [[ ! -L "$ops/$path" ]] || fail '执行器锁不是常规文件。'
done
exec 8>>"$ops/bootstrap.lock"
flock -n 8 || fail '另一个初始化正在执行。'
exec 7>>"$ops/worker.lock"
flock -n 7 || fail '已有执行器工作中，请在任务结束后重试。'
for path in inbox/request.json app-inbox/request.json public/running.json public/recovery.json; do
  [[ ! -e "$ops/$path" && ! -L "$ops/$path" ]] || fail '存在升级任务或待恢复标记。'
done
trusted "$ops/policy"
trusted "$ops/policy/maintenance-key.pem"
openssl pkey -pubin -in "$ops/policy/maintenance-key.pem" -noout >/dev/null ||
  fail '请先确认已有部署密钥有效。'
system_state=$(systemctl show --property=SystemState --value)
[[ $system_state == running || $system_state == degraded ]] || fail '宿主机 systemd 未就绪。'
flock_path=$(command -v flock)
[[ $flock_path =~ ^/[a-zA-Z0-9_./-]+$ ]] || fail '找不到受支持的 flock。'

temp=$(mktemp -d "$ops/.bootstrap.XXXXXXXX")
runtime_container=
cleanup() {
  if [[ -n $runtime_container ]]; then docker rm "$runtime_container" >/dev/null || true; fi
  rm -f -- "$temp/node" "$temp/signing-key.pem" "$temp/release-key.pem" "$temp/releases.json" "$temp/releases.sig" "$temp/release.sig" "$temp/worker.service" "$temp/worker.timer"
  rmdir -- "$temp"
}
trap cleanup EXIT
node_supported() {
  "$1" -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exitCode = major < 22 || (major === 22 && minor < 12) ? 1 : 0' >/dev/null 2>&1
}
trusted_host_node() {
  local path=$1 mode
  [[ $path =~ ^/[a-zA-Z0-9_./-]+$ && -f $path && -x $path ]] || return 1
  # The service runs as root, so verify the executable and its parent directories before running it.
  while :; do
    [[ ! -L $path && $(stat -c %u -- "$path") == 0 ]] || return 1
    mode=$(stat -c %a -- "$path") || return 1
    (( (8#$mode & 0022) == 0 )) || return 1
    [[ $path != / ]] || break
    path=$(dirname -- "$path")
  done
}
node_candidate=$(command -v node || true)
node_path=
if [[ $node_candidate == /* ]]; then
  node_path=$(readlink -f -- "$node_candidate" || true)
fi
private="$ops/owner"
if [[ -e $private ]]; then trusted "$private"; fi
bundled="$private/node"
install_node=false
if [[ -e $bundled || -L $bundled ]]; then
  trusted "$bundled"
  node_supported "$bundled" || fail '已有 DeptFlow 私有 Node 不能在当前宿主机运行。'
  node_path=$bundled
elif ! trusted_host_node "$node_path" || ! node_supported "$node_path"; then
  printf '%s\n' '宿主 Node 未通过归属或版本检查，改用已校验生产镜像中的 Node。'
  runtime_container=$(docker create --network none "$image_id")
  [[ $runtime_container =~ ^[a-f0-9]{64}$ ]]
  docker cp "$runtime_container:/usr/local/bin/node" "$temp/node"
  docker rm "$runtime_container" >/dev/null
  runtime_container=
  node_supported "$temp/node" || fail '镜像内 Node 与宿主机不兼容，宿主需 Node.js 22.12 或更高版本。'
  node_path=$bundled
  install_node=true
fi

signer="$private/release-signing-key.pem"
if [[ -e $signer ]]; then
  trusted "$signer"
  [[ $(stat -c %a -- "$signer") == 600 ]] || fail '已有签名私钥权限须为 0600。'
  signing_input=$signer
else
  [[ ! -e $ops/policy/release-key.pem ]] || fail '部署已有签名信任根，请使用原发布签名者。'
  signing_input="$temp/signing-key.pem"
  openssl genpkey -algorithm ED25519 -out "$signing_input"
fi
openssl pkey -in "$signing_input" -pubout > "$temp/release-key.pem"
printf '{"schema":1,"repository":"%s","releases":[{"id":"deptflow-0.7.4","version":"0.7.4","sourceSha":"%s","imageDigest":"%s","platform":"linux/amd64","deployProtocol":1}]}\n' \
  "$repo" "$target_sha" "$target_digest" > "$temp/releases.json"
openssl pkeyutl -sign -rawin -inkey "$signing_input" -in "$temp/releases.json" -out "$temp/release.sig"
openssl base64 -A -in "$temp/release.sig" > "$temp/releases.sig"
openssl pkeyutl -verify -rawin -pubin -inkey "$temp/release-key.pem" -in "$temp/releases.json" \
  -sigfile "$temp/release.sig" >/dev/null
for path in release-key.pem releases.json releases.sig; do
  if [[ -e "$ops/policy/$path" || -L "$ops/policy/$path" ]]; then
    trusted "$ops/policy/$path"
    cmp -s -- "$temp/$path" "$ops/policy/$path" || fail '已有发布清单或信任根与本次设置不同。'
  fi
done

unit="deptflow-maintenance-${id:0:12}-worker"
units=/etc/systemd/system
cat > "$temp/worker.service" <<EOF
[Unit]
Description=DeptFlow maintenance worker
After=docker.service

[Service]
Type=oneshot
WorkingDirectory=$PWD
ExecStart=$flock_path -n -E 0 $ops/worker.lock $node_path $PWD/scripts/ops-worker.mjs
TimeoutStartSec=17min
KillMode=control-group
UMask=0027
EOF
cat > "$temp/worker.timer" <<EOF
[Unit]
Description=Run the DeptFlow maintenance worker

[Timer]
OnBootSec=10s
OnUnitInactiveSec=5s
AccuracySec=1s

[Install]
WantedBy=timers.target
EOF
for type in service timer; do
  fragment=$(systemctl show --property=FragmentPath --value "$unit.$type" || true)
  [[ -z $fragment || $fragment == "$units/$unit.$type" ]] || fail '已存在其他同名 systemd 单元。'
  if [[ -e "$units/$unit.$type" || -L "$units/$unit.$type" ]]; then
    trusted "$units/$unit.$type"
    cmp -s -- "$temp/worker.$type" "$units/$unit.$type" || fail '宿主机已有不同的执行器设置。'
  fi
done
for path in public public/jobs progress backups owner app-inbox; do
  [[ ! -L "$ops/$path" ]] || fail '维护目录不能是符号链接。'
done
install -d -m 0700 -- "$private" "$ops/backups"
for path in policy public public/jobs progress; do
  install -d -g 1000 -m 2750 -- "$ops/$path"
done
install -d -g 1000 -m 2770 -- "$ops/app-inbox"
if [[ $install_node == true ]]; then install -m 0700 -- "$temp/node" "$bundled"; fi
if [[ $signing_input != "$signer" ]]; then install -m 0600 -- "$signing_input" "$signer"; fi
for path in release-key.pem releases.json releases.sig; do
  if [[ ! -e "$ops/policy/$path" ]]; then
    chgrp 1000 -- "$temp/$path"
    chmod 0640 -- "$temp/$path"
    mv -T -- "$temp/$path" "$ops/policy/$path"
  fi
done
for type in service timer; do
  if [[ ! -e "$units/$unit.$type" ]]; then
    install -m 0644 -- "$temp/worker.$type" "$units/$unit.$type"
  fi
done
sync -f "$ops"
flock -u 7
systemctl daemon-reload
systemctl enable --now "$unit.timer"
systemctl start "$unit.service"
for ((attempt=0; attempt<15; attempt++)); do
  if "$node_path" -e '
    const fs = require("node:fs"), value = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const baseline = value.activeRelease;
    if (baseline?.version !== "0.7.3" || baseline.sourceSha !== process.argv[2] ||
        value.health.app !== "healthy" || value.health.database !== "healthy" ||
        value.recoveryRequired || Date.now() - Date.parse(value.observedAt) >= 45000) process.exitCode = 1;
  ' "$ops/public/status.json" "$old_sha" 2>/dev/null; then
    printf 'DeptFlow 宿主执行器已就绪，0.7.4 固定镜像的签名发布已授权。\n'
    exit 0
  fi
  sleep 1
done
fail 'systemd 已加载执行器，但未确认线上 0.7.3 状态。请检查宿主执行器日志。'
