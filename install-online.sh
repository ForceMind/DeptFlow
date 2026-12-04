#!/usr/bin/env bash
# DeptFlow's production source is fixed. No arbitrary repository/local-source option.
set -euo pipefail
umask 077
readonly source_repository=https://github.com/ForceMind/DeptFlow.git
readonly dev_ref=refs/remotes/origin/dev
readonly default_revision=a158ceff47f457daf98c3e528e0b54b75c354a8c
readonly default_release_image=ghcr.io/forcemind/deptflow@sha256:444b147d421653ef111ae6351e8f6565adbeb165c9345f547a327c7ccfdef02b
revision=$default_revision
release_image=''
source_ref=$dev_ref
directory=''
temporary_directory=''
fail() { printf 'DeptFlow: %s\n' "$*" >&2; exit 1; }
usage() {
  printf '%s\n' '用法：bash install-online.sh [--directory PATH] [--revision FULL_SHA|vX.Y.Z|dev] [--image GHCR_DIGEST]' \
    "默认部署已验收提交：$default_revision" \
    '未指定目录时识别当前同源 dev checkout，否则安装到 $HOME/deptflow。' \
    '使用完整提交 SHA 时，GitHub 获取失败会自动尝试备用镜像。' \
    '指定 --revision dev 可跟随开发分支。不安装依赖，不使用 sudo。'
}
while (( $# )); do
  case "$1" in
    --directory|--revision)
      (( $# >= 2 )) || fail "$1 缺少值。"
      if [[ $1 == --directory ]]; then directory=$2; else revision=$2; fi
      shift 2 ;;
    --image)
      (( $# >= 2 )) && [[ -n $2 ]] || fail '--image 须提供固定摘要。'
      release_image=$2
      shift 2 ;;
    --help|-h) usage; exit 0 ;;
    *) fail "不支持参数 $1；使用 --help 查看用法。" ;;
  esac
done
if [[ -z $release_image && $revision == "$default_revision" ]]; then
  release_image=$default_release_image
fi
[[ $revision == dev || $revision =~ ^[a-fA-F0-9]{40}$ || $revision =~ ^v[0-9]+\.[0-9]+\.[0-9]+([.-][a-zA-Z0-9.-]+)?$ ]] || fail 'revision 只接受 dev、完整提交 SHA 或 vX.Y.Z 版本标签。'
if [[ -n $release_image ]]; then
  [[ $revision =~ ^[a-fA-F0-9]{40}$ && $release_image =~ ^ghcr\.io/forcemind/deptflow@sha256:[0-9a-f]{64}$ ]] || \
    fail '镜像部署须使用完整提交 SHA 和官方 GHCR 固定摘要。'
fi
[[ $(uname -s) == Linux ]] || fail '在线安装仅支持 Linux。'
for dependency in git docker flock mktemp timeout; do
  command -v "$dependency" >/dev/null || fail "缺少 $dependency，请先由服务器维护人安装。"
done
docker compose version >/dev/null || fail '需要 Docker Compose v2。'
docker info >/dev/null 2>&1 || fail '当前用户无法连接 Docker daemon；请先核对 Docker 服务及账号权限。'
same_origin() {
  local actual
  # Origin identity is the stored URL. Git may rewrite the URL used for transport.
  actual=$(git -C "$1" config --local --get-all remote.origin.url 2>/dev/null) || return 1
  [[ $actual == "$source_repository" || $actual == https://github.com/ForceMind/DeptFlow ]]
}
if [[ -z $directory ]]; then
  current_root=$(git rev-parse --show-toplevel 2>/dev/null || true)
  if [[ -n $current_root ]] && same_origin "$current_root"; then
    directory=$current_root
  else
    directory=${HOME:?HOME 未设置}/deptflow
  fi
fi
[[ ! -L $directory ]] || fail '安装目标不能是符号链接。'
parent=$(cd -- "$(dirname -- "$directory")" && pwd -P) || fail '目标父目录不存在或不可访问。'
name=$(basename -- "$directory")
[[ -n $name && $name != . && $name != .. && $name != / ]] || fail '目标目录无效。'
directory="$parent/$name"
# A per-target lock also serializes fresh installations before the target exists.
lock="$parent/.${name}.installer.lock"
[[ ! -L $lock && ( ! -e $lock || -f $lock ) ]] || fail '安装锁不是常规文件。'
exec 9>>"$lock"
flock -n 9 || fail '同一目录已有安装或升级正在运行。'
cleanup() {
  if [[ -n $temporary_directory ]]; then rm -rf -- "$temporary_directory"; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
fetch_source() {
  local repository=$1 mirror
  if timeout 60s git -C "$repository" -c "remote.origin.url=$source_repository" \
      fetch --tags origin "refs/heads/dev:$dev_ref"; then
    return
  fi
  [[ $revision =~ ^[a-fA-F0-9]{40}$ ]] || fail 'GitHub 获取失败；使用镜像时请通过 --revision 指定已验收的完整提交 SHA。'
  for mirror in https://ghfast.top https://gh-proxy.com https://githubproxy.cc; do
    printf '正在尝试源码镜像：%s\n' "$mirror"
    # Use the mirror only for the pinned commit. Keep origin and its tracking ref intact.
    if GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
        timeout 60s git -C "$repository" -c credential.helper= -c http.extraHeader= \
        -c http.sslVerify=true -c fetch.fsckObjects=true \
        fetch --no-tags "$mirror/$source_repository" refs/heads/dev &&
       git -C "$repository" merge-base --is-ancestor "$revision" FETCH_HEAD 2>/dev/null; then
      source_ref=FETCH_HEAD
      return
    fi
  done
  fail '所有源码镜像均未能取得指定提交。请核对服务器网络和提交 SHA。'
}
select_revision() {
  local repository=$1 selected
  if [[ $revision == dev ]]; then
    selected=$(git -C "$repository" rev-parse --verify refs/remotes/origin/dev^{commit})
  elif [[ $revision == v* ]]; then
    selected=$(git -C "$repository" rev-parse --verify "refs/tags/${revision}^{commit}") || fail '版本标签不存在。'
  else
    selected=$(git -C "$repository" rev-parse --verify "${revision}^{commit}") || fail '提交不存在。'
  fi
  git -C "$repository" merge-base --is-ancestor "$selected" "$source_ref" || fail '指定版本不属于获取到的 dev 历史。'
  local tracked_state
  tracked_state=$(git -C "$repository" ls-tree -r --name-only "$selected" -- .local) || fail '无法核对目标版本的本地状态路径。'
  [[ -z $tracked_state ]] || fail '目标版本跟踪了本地状态目录；拒绝部署。'
  printf '%s\n' "$selected"
}
printf 'DeptFlow 固定来源：%s\n目标目录：%s\n选择版本：%s\n' "$source_repository" "$directory" "$revision"
if [[ -e $directory ]]; then
  [[ -d $directory ]] || fail '目标已存在且不是目录；不会覆盖。'
  actual_root=$(git -C "$directory" rev-parse --show-toplevel 2>/dev/null) || fail '目标已有用户目录且不是 Git checkout；不会覆盖。'
  [[ $(cd -- "$actual_root" && pwd -P) == "$directory" ]] || fail '目标必须是独立仓库根目录。'
  same_origin "$directory" || fail '已有仓库不是固定 DeptFlow 来源；不会修改。'
  [[ $(git -C "$directory" branch --show-current) == dev ]] || fail '已有仓库必须处于 dev 分支；不会自动切换分支。'
  worktree_status=$(git -C "$directory" status --porcelain --untracked-files=normal) || fail '无法核对已有仓库差异。'
  [[ -z $worktree_status ]] || fail '已有仓库有未提交或未跟踪文件；请先自行处理，不会 stash/reset/clean。'
  fetch_source "$directory"
  selected=$(select_revision "$directory")
  if [[ -n ${DEPTFLOW_OPS_JOB_ID:-} ]]; then
    [[ -f $directory/.local/server/deploy.env && -n $release_image ]] || fail '远程维护只能升级已有的固定镜像部署。'
    git -C "$directory" cat-file -e "$selected:scripts/deploy-ops.sh" || fail '目标版本不支持远程升级恢复点。'
    git -C "$directory" grep -qF 'ops_save_recovery_point' "$selected" -- scripts/deploy.sh || fail '目标版本不支持远程升级阶段跟踪。'
  fi
  git -C "$directory" merge-base --is-ancestor HEAD "$selected" || fail '本地提交无法快进到目标版本；不自动降级或覆盖本地历史。'
  # Public source files must be readable by the image and database users.
  (umask 022; git -C "$directory" merge --ff-only "$selected")
else
  [[ -z ${DEPTFLOW_OPS_JOB_ID:-} ]] || fail '远程维护不能创建新实例。'
  temporary_directory=$(mktemp -d "$parent/.deptflow-install.XXXXXXXX")
  repository="$temporary_directory/checkout"
  (umask 022; git init --quiet "$repository")
  git -C "$repository" remote add origin "$source_repository"
  fetch_source "$repository"
  selected=$(select_revision "$repository")
  (umask 022; git -C "$repository" checkout --quiet -b dev "$selected")
  # GNU mv's no-clobber plus a post-check protects a directory created meanwhile.
  mv --no-clobber --no-target-directory -- "$repository" "$directory"
  [[ ! -e $repository ]] || fail '目标目录在安装期间已被创建；未覆盖。'
fi
[[ -f $directory/scripts/deploy.sh ]] || fail '该版本没有 scripts/deploy.sh，无法部署。'
if [[ ! -f $directory/.local/server/deploy.env ]]; then
  input_error() {
    local key=$1 value=$2 authority hostname port
    if [[ $key != APP_ORIGIN ]]; then
      value=${value#"${value%%[![:space:]]*}"}
      value=${value%"${value##*[![:space:]]}"}
    fi
    case "$key" in
      APP_ORIGIN)
        authority=${value#https://}
        hostname=${authority%%:*}
        port=${authority#*:}
        local label='[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?'
        local suffix='[a-z]([a-z0-9-]{0,61}[a-z0-9])?'
        if [[ $value == https://* && ${#hostname} -le 253 && $hostname =~ ^($label\.)+$suffix$ ]] &&
           [[ $authority == "$hostname" || ( $port =~ ^(0|[1-9][0-9]{0,4})$ && $port -le 65535 && $port != 443 ) ]]; then
          return 0
        fi
        printf '%s\n' '请输入完整 HTTPS 域名，例如 https://deptflow.example.com，结尾不要加斜杠。'
        ;;
      ADMIN_EMAIL)
        if [[ ${#value} -le 254 && $value =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]; then return 0; fi
        printf '%s\n' '请输入有效的首管理员邮箱。'
        ;;
      *)
        if [[ $value =~ [^[:space:]] && ${#value} -le 120 ]]; then return 0; fi
        printf '%s 须为 1–120 个字符。\n' "$3"
        ;;
    esac
  }
  prompt() {
    local key=$1 label=$2 value message
    if [[ -v $key ]]; then
      value=${!key}
      message=$(input_error "$key" "$value" "$label")
      [[ -z $message ]] || fail "$key 无效。$message"
    else
      while true; do
        if ! read -r -p "$label：" value </dev/tty; then
          fail "未读取到 $key。非交互环境须通过环境变量提供。"
        fi
        message=$(input_error "$key" "$value" "$label")
        [[ -n $message ]] || break
        printf '%s\n' "$message" >&2
      done
    fi
    printf -v "$key" '%s' "$value"
    export "$key"
  }
  prompt APP_ORIGIN 'HTTPS 访问地址（例如 https://deptflow.example.com）'
  prompt ADMIN_EMAIL '首管理员邮箱'
  prompt ADMIN_NAME '首管理员姓名'
  prompt ORGANIZATION_NAME '组织名称'
fi
printf '将部署提交：%s\n' "$(git -C "$directory" rev-parse HEAD)"
cd -- "$directory"
deploy_args=()
if [[ -n $release_image ]]; then
  deploy_args=(--image "$release_image")
  # Published checkouts always request a pull. Reuse only the exact local digest
  # during installation; deploy.sh still verifies the image's source revision.
  export DEPTFLOW_PINNED_IMAGE="$release_image"
  export DEPTFLOW_PINNED_TAG="${release_image%@*}:sha-$selected"
  docker() {
    if [[ ${1:-} == pull && $# == 2 && $2 == "$DEPTFLOW_PINNED_IMAGE" ]]; then
      if command docker image inspect "$2" >/dev/null 2>&1; then
        printf '使用本机已缓存的固定镜像：%s\n' "$2"
        return 0
      fi
      if command docker "$@"; then return 0; fi
      printf '%s\n' '尝试按提交标签取得镜像，然后核对固定摘要。'
      command docker pull "$DEPTFLOW_PINNED_TAG" || return
      if ! command docker image inspect "$2" >/dev/null 2>&1; then
        printf '%s\n' '下载的镜像未匹配固定摘要，部署已停止。' >&2
        return 1
      fi
      return 0
    fi
    command docker "$@"
  }
  export -f docker
fi
bash scripts/deploy.sh "${deploy_args[@]}"
printf 'DeptFlow 已完成部署命令。安装位置：%s\n' "$directory"
