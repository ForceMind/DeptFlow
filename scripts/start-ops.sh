#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
cd -- "$(pwd -P)"
export DEPLOY_OPS_DIR="$PWD/.local/ops"
[[ ${DEPLOY_OPS_IMAGE:-} =~ ^ghcr\.io/forcemind/deptflow@sha256:[0-9a-f]{64}$ ]] || {
  printf '%s\n' '请设置经过验收的 DeptFlow GHCR 固定镜像摘要。' >&2; exit 2;
}
for path in policy/config.json policy/release-key.pem policy/releases.json policy/releases.sig; do
  [[ -f "$DEPLOY_OPS_DIR/$path" ]] || { printf '%s\n' '远程维护配置或签名发布清单尚未准备好。' >&2; exit 2; }
done
for path in inbox public/jobs progress backups; do
  [[ -d "$DEPLOY_OPS_DIR/$path" ]] || { printf '%s\n' '远程维护目录尚未准备好。' >&2; exit 2; }
done
checkout_id=$(printf '%s' "$PWD" | sha256sum | cut -c 1-12)
export DEPLOY_OPS_PROJECT="deptflow-ops-$checkout_id"
docker compose -f deploy/ops.compose.yaml up -d --no-build --wait --wait-timeout 30
