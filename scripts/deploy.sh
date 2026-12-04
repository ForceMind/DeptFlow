#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
cd -- "$(pwd -P)"
ci_args=()
release_image=''
while (( $# )); do
  case "$1" in
    --ci-loopback) ci_args=(--ci-loopback); shift ;;
    --image)
      (( $# >= 2 )) && [[ -n $2 ]] || { printf '%s\n' '--image 须提供固定摘要。' >&2; exit 2; }
      release_image=$2
      shift 2 ;;
    *) printf '%s\n' '用法：bash scripts/deploy.sh [--image GHCR_DIGEST] [--ci-loopback]' >&2; exit 2 ;;
  esac
done
command -v docker >/dev/null
command -v flock >/dev/null
command -v sha256sum >/dev/null
docker compose version >/dev/null
mkdir -p .local/server
chmod 700 .local/server
exec 9>.local/server/deploy.lock
flock -n 9 || { printf '%s\n' '另一个部署正在运行；本次停止。' >&2; exit 1; }
env_file="$PWD/.local/server/deploy.env"
checkout_id=$(printf '%s' "$PWD" | sha256sum | cut -d ' ' -f 1)
project=${DEPLOY_PROJECT:-deptflow-${checkout_id:0:12}}
image=${DEPLOY_IMAGE:-deptflow-${checkout_id:0:12}:local}
# Existing config selects the same image even when no input variables are set.
if [[ -f "$env_file" ]]; then
  saved_image=$(sed -n 's/^DEPLOY_IMAGE=//p' "$env_file")
  saved_release_image=$(sed -n 's/^DEPLOY_RELEASE_IMAGE=//p' "$env_file")
  saved_project=$(sed -n 's/^DEPLOY_PROJECT=//p' "$env_file")
  saved_checkout=$(sed -n 's/^DEPLOY_CHECKOUT_ID=//p' "$env_file")
  if [[ -n "$saved_checkout" && "$saved_checkout" != "$checkout_id" ]]; then
    printf '%s\n' '已有配置属于其他 checkout；部署已停止。' >&2; exit 1
  fi
  if [[ ( -n ${DEPLOY_IMAGE:-} && "$DEPLOY_IMAGE" != "$saved_image" ) ||
        ( -n ${DEPLOY_PROJECT:-} && "$DEPLOY_PROJECT" != "$saved_project" ) ]]; then
    printf '%s\n' '输入与已有项目或镜像不同；部署已停止。' >&2; exit 1
  fi
  image=${DEPLOY_IMAGE:-$saved_image}
  project=${DEPLOY_PROJECT:-$saved_project}
  release_image=${release_image:-$saved_release_image}
fi
[[ -z $release_image || $release_image =~ ^ghcr\.io/forcemind/deptflow@sha256:[0-9a-f]{64}$ ]] || {
  printf '%s\n' '生产镜像须使用官方 GHCR 仓库及固定 sha256 摘要。' >&2; exit 2;
}
[[ "$project" =~ ^[a-z0-9][a-z0-9_-]*$ && "$image" =~ ^[a-zA-Z0-9][a-zA-Z0-9/_.:-]*$ ]] || {
  printf '%s\n' '部署项目或镜像名无效。' >&2; exit 1;
}
# Separate checkouts can explicitly request the same project or image. Serialize
# the ownership check and mutation on this Docker host; never unlink lock files.
project_lock=$(printf '%s' "$project" | sha256sum | cut -d ' ' -f 1)
image_lock=$(printf '%s' "$image" | sha256sum | cut -d ' ' -f 1)
exec 8>>"/tmp/deptflow-project-${project_lock}.lock"
flock -n 8 || { printf '%s\n' '该 Compose 项目正在部署；本次停止。' >&2; exit 1; }
exec 7>>"/tmp/deptflow-image-${image_lock}.lock"
flock -n 7 || { printf '%s\n' '该镜像正在构建；本次停止。' >&2; exit 1; }
source scripts/deploy-ownership.sh
assert_deployment_ownership
source scripts/deploy-ops.sh
if [[ -n ${DEPTFLOW_OPS_JOB_ID:-} ]]; then
  ops_check_baseline || { printf '%s\n' '远程升级的运行基线或端口无法确认。' >&2; exit 1; }
fi
runtime_image=$image
if [[ -n $release_image ]]; then
  revision=$(git rev-parse --verify HEAD)
  ops_phase pull
  printf '拉取固定生产镜像：%s\n' "$release_image"
  docker pull "$release_image"
  image_revision=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$release_image")
  [[ $image_revision == "$revision" ]] || {
    printf '%s\n' '镜像提交与当前 checkout 不一致；部署已停止。' >&2; exit 1;
  }
  if [[ -n ${DEPTFLOW_OPS_JOB_ID:-} ]]; then
    image_source=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.source"}}' "$release_image")
    [[ $image_source == 'https://github.com/ForceMind/DeptFlow' ]] || {
      printf '%s\n' '远程维护仅部署官方构建来源的镜像。' >&2; exit 1;
    }
  fi
  runtime_image=$release_image
else
  printf '%s\n' '构建当前 checkout 的生产镜像……'
  docker build --tag "$image" --label "io.deptflow.checkout=$checkout_id" .
fi
if [[ -n ${DEPTFLOW_OPS_JOB_ID:-} ]]; then
  ops_save_recovery_point
fi
docker run --rm --user "$(id -u):$(id -g)" \
  --mount "type=bind,src=$PWD/.local/server,dst=/state" \
  -e APP_ORIGIN -e APP_PORT -e ADMIN_EMAIL -e ADMIN_NAME -e ORGANIZATION_NAME \
  -e DEPTFLOW_LOGIN_IP_HEADER \
  -e DEPLOY_PROJECT -e DEPLOY_IMAGE \
  -e "DEPLOY_RELEASE_IMAGE=$release_image" \
  -e "DEPLOY_CHECKOUT_ID=$checkout_id" \
  "$runtime_image" node scripts/deploy-config.mjs "${ci_args[@]}"
# Compose gives exported shell variables precedence over --env-file. From here
# onward the saved configuration must be the sole source of deployment values.
unset POSTGRES_PASSWORD MIGRATION_PASSWORD APP_PASSWORD MIGRATION_DATABASE_URL DATABASE_URL
unset APP_ORIGIN APP_PORT SESSION_ALLOW_INSECURE_LOOPBACK TRUST_HTTPS_PROXY DEPLOY_PROJECT DEPLOY_IMAGE DEPLOY_RELEASE_IMAGE
unset DEPTFLOW_LOGIN_IP_HEADER
unset COMPOSE_PROJECT_NAME DEPLOY_CHECKOUT_ID DEPLOY_OWNED_RESOURCES
unset ADMIN_EMAIL_B64 ADMIN_NAME_B64 ORGANIZATION_NAME_B64
unset DEPTFLOW_OPENAI_API_KEY DEPTFLOW_OPENAI_MODEL DEPTFLOW_AI_ENCRYPTION_KEY
compose=(docker compose --env-file "$env_file" -f compose.yaml)
if grep -qx 'DEPLOY_OWNED_RESOURCES=true' "$env_file"; then
  compose+=(-f compose-owned.yaml)
fi
save_app_port() {
  local container mapping port
  container=$("${compose[@]}" ps -a -q app)
  [[ -n "$container" ]] || return 0
  mapping=$(docker inspect --format '{{range (index .NetworkSettings.Ports "3000/tcp")}}{{println .HostIp .HostPort}}{{end}}' "$container")
  [[ -n "$mapping" ]] || return 0
  if [[ ! "$mapping" =~ ^127\.0\.0\.1\ ([0-9]+)$ ]]; then
    printf '%s\n' '应用端口映射不是单一的本机回环地址；部署已停止。' >&2; return 1
  fi
  port=${BASH_REMATCH[1]}
  docker run --rm --user "$(id -u):$(id -g)" \
    --mount "type=bind,src=$PWD/.local/server,dst=/state" \
    -e "DEPLOY_CHECKOUT_ID=$checkout_id" -e "DEPLOY_SELECTED_PORT=$port" \
    "$runtime_image" node scripts/deploy-config.mjs --save-port
}
# Recover an allocation made just before a previous interrupted state write.
assert_deployment_ownership
save_app_port
"${compose[@]}" up -d --wait --wait-timeout 180 db
ops_phase migrate
"${compose[@]}" run --rm -T migrate
bootstrap_args=()
if [[ ${ACCOUNT_PASSWORD+x} ]]; then bootstrap_args+=(-e ACCOUNT_PASSWORD); fi
if [[ -t 0 && -t 1 ]]; then
  "${compose[@]}" run --rm "${bootstrap_args[@]}" bootstrap
else
  "${compose[@]}" run --rm -T "${bootstrap_args[@]}" bootstrap
fi
app_status=0
# Mount only public verification data, sanitized state and a separate signed inbox.
mkdir -p .local/ops
for directory in policy public progress app-inbox; do
  path=".local/ops/$directory"
  [[ -d $path ]] || mkdir -m 0755 -- "$path"
done
ops_phase start
"${compose[@]}" up -d --wait --wait-timeout 240 app || app_status=$?
# Preserve the allocation even if health checks fail, so retry keeps this port.
save_app_port
(( app_status == 0 )) || exit "$app_status"
port=$(sed -n 's/^APP_PORT=//p' "$env_file")
[[ "$port" =~ ^[0-9]+$ ]] || { printf '%s\n' '未能确认并保存应用端口；部署已停止。' >&2; exit 1; }
ops_phase health_check
printf '容器与数据库健康检查已通过。HTTPS 反代上游：http://127.0.0.1:%s\n' "$port"
"${compose[@]}" ps
