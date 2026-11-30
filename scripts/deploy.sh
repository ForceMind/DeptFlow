#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
ci_args=()
if [[ ${1:-} == --ci-loopback && $# == 1 ]]; then
  ci_args=(--ci-loopback)
elif (( $# )); then
  printf '%s\n' '用法：bash scripts/deploy.sh [--ci-loopback]。CI 开关仅用于一次性回环测试。' >&2
  exit 2
fi
command -v docker >/dev/null
command -v flock >/dev/null
docker compose version >/dev/null
mkdir -p .local/server
chmod 700 .local/server
exec 9>.local/server/deploy.lock
flock -n 9 || { printf '%s\n' '另一个部署正在运行；本次停止。' >&2; exit 1; }
env_file="$PWD/.local/server/deploy.env"
image=${DEPLOY_IMAGE:-deptflow:local}
# Existing config selects the same image even when no input variables are set.
if [[ -f "$env_file" ]]; then
  saved_image=$(sed -n 's/^DEPLOY_IMAGE=//p' "$env_file")
  image=${DEPLOY_IMAGE:-$saved_image}
fi
printf '%s\n' '构建当前 checkout 的生产镜像……'
docker build --tag "$image" .
docker run --rm --user "$(id -u):$(id -g)" \
  --mount "type=bind,src=$PWD/.local/server,dst=/state" \
  -e APP_ORIGIN -e APP_PORT -e ADMIN_EMAIL -e ADMIN_NAME -e ORGANIZATION_NAME \
  -e DEPLOY_PROJECT -e DEPLOY_IMAGE \
  "$image" node scripts/deploy-config.mjs "${ci_args[@]}"
# Compose gives exported shell variables precedence over --env-file. From here
# onward the saved configuration must be the sole source of deployment values.
unset POSTGRES_PASSWORD MIGRATION_PASSWORD APP_PASSWORD MIGRATION_DATABASE_URL DATABASE_URL
unset APP_ORIGIN APP_PORT SESSION_ALLOW_INSECURE_LOOPBACK TRUST_HTTPS_PROXY DEPLOY_PROJECT DEPLOY_IMAGE
unset ADMIN_EMAIL_B64 ADMIN_NAME_B64 ORGANIZATION_NAME_B64
unset DEPTFLOW_OPENAI_API_KEY DEPTFLOW_OPENAI_MODEL
compose=(docker compose --env-file "$env_file" -f compose.yaml)
"${compose[@]}" up -d --wait --wait-timeout 180 db
"${compose[@]}" run --rm -T migrate
bootstrap_args=()
if [[ ${ACCOUNT_PASSWORD+x} ]]; then bootstrap_args+=(-e ACCOUNT_PASSWORD); fi
if [[ -t 0 && -t 1 ]]; then
  "${compose[@]}" run --rm "${bootstrap_args[@]}" bootstrap
else
  "${compose[@]}" run --rm -T "${bootstrap_args[@]}" bootstrap
fi
"${compose[@]}" up -d --wait --wait-timeout 240 app
printf '%s\n' '容器与数据库健康检查已通过。请经已配置的 HTTPS 反向代理验证登录。'
"${compose[@]}" ps
