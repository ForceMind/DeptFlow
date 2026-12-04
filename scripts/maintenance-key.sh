#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
[[ -f .local/server/deploy.env ]] || { printf '%s\n' '请从已部署的 DeptFlow 目录执行。' >&2; exit 1; }
policy=.local/ops/policy
operation=${1:-generate}
case ${2:-deploy} in
  deploy) key_name=maintenance-key; prefix=dfm ;;
  diagnostics) key_name=diagnostics-key; prefix=dfd ;;
  *) operation=invalid ;;
esac
if [[ $# -gt 2 || ! $operation =~ ^(generate|rotate|revoke)$ ]]; then
  printf '%s\n' '用法：bash scripts/maintenance-key.sh [generate|rotate|revoke] [deploy|diagnostics]' >&2
  exit 2
fi
mkdir -p -- "$policy"
file="$policy/$key_name.pem"
exec 9>".local/ops/maintenance-key.lock"
flock -x 9
case $operation in
  generate) [[ ! -e $file ]] || { printf '%s\n' '已有维护密钥。轮换请使用 rotate。' >&2; exit 1; } ;;
  rotate) [[ -f $file ]] || { printf '%s\n' '请先生成维护密钥。' >&2; exit 1; } ;;
  revoke) rm -f -- "$file"; sync -f "$policy"; printf '%s\n' '维护密钥已撤销。'; exit 0 ;;
esac
temporary=$(mktemp "$policy/.$key_name.XXXXXXXX")
trap 'rm -f -- "$temporary"' EXIT
# Keep the private DER key in shell memory. The durable file is only the public key.
token=$(openssl genpkey -algorithm ED25519 -outform DER | openssl base64 -A | tr -- '+/' '-_')
[[ $token =~ ^[A-Za-z0-9_-]{64}$ ]]
printf '%s' "$token" | tr -- '_-' '/+' | openssl base64 -d -A |
  openssl pkey -inform DER -pubout > "$temporary"
chmod 644 "$temporary"
sync -f "$temporary"
mv -T -- "$temporary" "$file"
sync -f "$policy"
printf '%s_%s\n' "$prefix" "$token"
