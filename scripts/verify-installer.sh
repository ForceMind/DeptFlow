#!/usr/bin/env bash
# Isolated installer contract test. It does not deploy Docker or use a network.
# Production install-online.sh has no local-source or CI bypass switch.
set -euo pipefail
umask 077
installer=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)/install-online.sh
test_root=$(mktemp -d)
trap 'rm -rf -- "$test_root"' EXIT
export INSTALLER_REAL_GIT
INSTALLER_REAL_GIT=$(command -v git)
export INSTALLER_FIXTURE_SOURCE="$test_root/source"
export INSTALLER_TEST_LOG="$test_root/deploy.log"
export INSTALLER_FETCH_LOG="$test_root/fetch.log"
mkdir -p "$test_root/bin" "$test_root/source/scripts"
"$INSTALLER_REAL_GIT" init --quiet -b dev "$test_root/source"
"$INSTALLER_REAL_GIT" -C "$test_root/source" config user.name 'Installer CI'
"$INSTALLER_REAL_GIT" -C "$test_root/source" config user.email installer-ci@example.com
printf '.local/\n' > "$test_root/source/.gitignore"
cat > "$test_root/source/scripts/deploy.sh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
[[ "$APP_ORIGIN|$ADMIN_EMAIL|$ADMIN_NAME|$ORGANIZATION_NAME" == "$INSTALLER_EXPECTED_PROFILE" ]]
if [[ -n ${INSTALLER_EXPECTED_IMAGE:-} ]]; then
  [[ $# == 2 && $1 == --image && $2 == "$INSTALLER_EXPECTED_IMAGE" ]]
else
  [[ $# == 0 ]]
fi
mkdir -p .local/server
if [[ ! -f .local/server/deploy.env ]]; then
  printf '%s\n' 'PRESERVED_CONFIG=fixture-only' > .local/server/deploy.env
fi
git rev-parse HEAD >> "$INSTALLER_TEST_LOG"
STUB
"$INSTALLER_REAL_GIT" -C "$test_root/source" add .
"$INSTALLER_REAL_GIT" -C "$test_root/source" commit --quiet -m 'fixture first release'
first=$("$INSTALLER_REAL_GIT" -C "$test_root/source" rev-parse HEAD)
"$INSTALLER_REAL_GIT" -C "$test_root/source" tag v0.0.1
printf 'fixture second release\n' > "$test_root/source/release.txt"
"$INSTALLER_REAL_GIT" -C "$test_root/source" add release.txt
"$INSTALLER_REAL_GIT" -C "$test_root/source" commit --quiet -m 'fixture next release'
second=$("$INSTALLER_REAL_GIT" -C "$test_root/source" rev-parse HEAD)
cat > "$test_root/bin/git" <<'WRAPPER'
#!/usr/bin/env bash
set -euo pipefail
args=("$@")
fetch=false
for index in "${!args[@]}"; do
  if [[ ${args[index]} == fetch ]]; then fetch=true; continue; fi
  [[ $fetch == true ]] || continue
  case "${args[index]}" in
    origin)
      printf '%s\n' origin >> "$INSTALLER_FETCH_LOG"
      [[ ${INSTALLER_SIMULATE_OUTAGE:-0} == 0 ]] || exit 1
      ;;
    https://ghfast.top/https://github.com/ForceMind/DeptFlow.git)
      printf '%s\n' ghfast.top >> "$INSTALLER_FETCH_LOG"
      exit 1
      ;;
    https://gh-proxy.com/https://github.com/ForceMind/DeptFlow.git)
      printf '%s\n' gh-proxy.com >> "$INSTALLER_FETCH_LOG"
      [[ ${GIT_TERMINAL_PROMPT:-} == 0 ]]
      ;;
    https://githubproxy.cc/https://github.com/ForceMind/DeptFlow.git)
      printf '%s\n' githubproxy.cc >> "$INSTALLER_FETCH_LOG"
      exit 1
      ;;
    *) continue ;;
  esac
  args[index]=$INSTALLER_FIXTURE_SOURCE
  break
done
exec "$INSTALLER_REAL_GIT" "${args[@]}"
WRAPPER
cat > "$test_root/bin/docker" <<'WRAPPER'
#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  'compose version'|'info') exit 0 ;;
  *) printf 'Unexpected Docker action in installer test\n' >&2; exit 99 ;;
esac
WRAPPER
chmod +x "$test_root/bin/git" "$test_root/bin/docker"
export PATH="$test_root/bin:$PATH"
export APP_ORIGIN=https://installer.example.com ADMIN_EMAIL=installer@example.com
export ADMIN_NAME='CI 管理员' ORGANIZATION_NAME='CI 示例组织'
export INSTALLER_EXPECTED_PROFILE="$APP_ORIGIN|$ADMIN_EMAIL|$ADMIN_NAME|$ORGANIZATION_NAME"
target="$test_root/installed"
# Exercise process substitution, fixed release, metadata and deployment dispatch.
bash <(cat "$installer") --directory "$target" --revision v0.0.1
[[ $(git -C "$target" rev-parse HEAD) == "$first" ]]
[[ $(stat -c '%a' "$target/scripts/deploy.sh") == 644 ]]
[[ $(git -C "$target" remote get-url origin) == https://github.com/ForceMind/DeptFlow.git ]]
cp "$target/.local/server/deploy.env" "$test_root/config-before"
bash "$installer" --directory "$target" --revision dev
[[ $(git -C "$target" rev-parse HEAD) == "$second" ]]
cmp "$test_root/config-before" "$target/.local/server/deploy.env"
# Auto-detect the current same-origin repository without needing HOME or a path.
# A Git transport rewrite must not change which checkout is accepted.
rewrite_key=url.https://mirror.example.test/https://github.com/.insteadOf
git -C "$target" config --local "$rewrite_key" https://github.com/
[[ $(git -C "$target" remote get-url origin) == https://mirror.example.test/https://github.com/ForceMind/DeptFlow.git ]]
(cd "$target" && HOME="$test_root" bash "$installer" --revision "$second")
[[ ! -e "$test_root/deptflow" ]]
[[ $(git -C "$target" config --local --get "$rewrite_key") == https://github.com/ ]]
git -C "$target" config --local --unset "$rewrite_key"
[[ $(wc -l < "$INSTALLER_TEST_LOG") -eq 3 ]]
expect_failure() {
  if bash "$installer" "$@" > "$test_root/rejected.log" 2>&1; then
    printf 'Installer unexpectedly accepted unsafe input: %s\n' "$*" >&2
    exit 1
  fi
}
expect_failure --directory "$target" --revision "$first"
printf '\n# user change\n' >> "$target/scripts/deploy.sh"
expect_failure --directory "$target"
git -C "$target" show HEAD:scripts/deploy.sh > "$target/scripts/deploy.sh"
printf 'user untracked file\n' > "$target/untracked.txt"
expect_failure --directory "$target"
rm -- "$target/untracked.txt"
git -C "$target" remote set-url origin https://github.com/example/unrelated.git
rewrite_key=url.https://github.com/ForceMind/DeptFlow.git.insteadOf
git -C "$target" config --local "$rewrite_key" https://github.com/example/unrelated.git
[[ $(git -C "$target" remote get-url origin) == https://github.com/ForceMind/DeptFlow.git ]]
expect_failure --directory "$target"
git -C "$target" config --local --unset "$rewrite_key"
git -C "$target" remote set-url origin https://github.com/ForceMind/DeptFlow.git
mkdir "$test_root/user-directory"
printf 'keep this user file\n' > "$test_root/user-directory/important.txt"
cp "$test_root/user-directory/important.txt" "$test_root/important-before"
expect_failure --directory "$test_root/user-directory"
cmp "$test_root/important-before" "$test_root/user-directory/important.txt"
expect_failure --directory "$test_root/other" --source-dir "$INSTALLER_FIXTURE_SOURCE"
expect_failure --directory "$test_root/other" --revision main
cmp "$test_root/config-before" "$target/.local/server/deploy.env"
[[ $(wc -l < "$INSTALLER_TEST_LOG") -eq 3 ]]

export INSTALLER_SIMULATE_OUTAGE=1
mirror_target="$test_root/mirror-installed"
: > "$INSTALLER_FETCH_LOG"
bash -c "$(cat "$installer")" -- --directory "$mirror_target" --revision "$first"
diff -u <(printf '%s\n' origin ghfast.top gh-proxy.com) "$INSTALLER_FETCH_LOG"
[[ $(git -C "$mirror_target" rev-parse HEAD) == "$first" ]]
[[ $(git -C "$mirror_target" remote get-url origin) == https://github.com/ForceMind/DeptFlow.git ]]
cp "$mirror_target/.local/server/deploy.env" "$test_root/mirror-config-before"
bash "$installer" --directory "$mirror_target" --revision "$second"
[[ $(git -C "$mirror_target" rev-parse HEAD) == "$second" ]]
cmp "$test_root/mirror-config-before" "$mirror_target/.local/server/deploy.env"

: > "$INSTALLER_FETCH_LOG"
expect_failure --directory "$test_root/unpinned" --revision dev
diff -u <(printf '%s\n' origin) "$INSTALLER_FETCH_LOG"
: > "$INSTALLER_FETCH_LOG"
expect_failure --directory "$test_root/missing" --revision 0000000000000000000000000000000000000000
diff -u <(printf '%s\n' origin ghfast.top gh-proxy.com githubproxy.cc) "$INSTALLER_FETCH_LOG"
: > "$INSTALLER_FETCH_LOG"
# The public release commit is absent from the fixture. Verify default pin selection
# and mirror attempts without contacting any external repository.
expect_failure --directory "$test_root/default"
default_revision=$(sed -n 's/^readonly default_revision=//p' "$installer")
[[ $default_revision =~ ^[0-9a-f]{40}$ ]]
grep -Fxq "选择版本：$default_revision" "$test_root/rejected.log"
diff -u <(printf '%s\n' origin ghfast.top gh-proxy.com githubproxy.cc) "$INSTALLER_FETCH_LOG"
[[ ! -e "$test_root/unpinned" && ! -e "$test_root/missing" && ! -e "$test_root/default" ]]
[[ $(wc -l < "$INSTALLER_TEST_LOG") -eq 5 ]]

# Run with a controlling terminal and no pre-filled deployment values, like an SSH install.
unset INSTALLER_SIMULATE_OUTAGE
export INSTALLER_ENTRY="$installer" INSTALLER_INTERACTIVE_TARGET="$test_root/interactive" INSTALLER_INTERACTIVE_REVISION="$first"
if ! printf '%s\n' 'installer.example.com' "$APP_ORIGIN" 'invalid-email' "$ADMIN_EMAIL" '' "$ADMIN_NAME" '' "$ORGANIZATION_NAME" |
    env -u APP_ORIGIN -u ADMIN_EMAIL -u ADMIN_NAME -u ORGANIZATION_NAME timeout 30s script -q -e \
      -c 'bash "$INSTALLER_ENTRY" --directory "$INSTALLER_INTERACTIVE_TARGET" --revision "$INSTALLER_INTERACTIVE_REVISION"' \
      /dev/null > "$test_root/interactive.log"; then
  cat "$test_root/interactive.log" >&2
  exit 1
fi
for prompt in 'HTTPS 访问地址（例如 https://deptflow.example.com）：' '首管理员邮箱：' '首管理员姓名：' '组织名称：'; do
  [[ $(grep -Fo "$prompt" "$test_root/interactive.log" | wc -l) -eq 2 ]] || {
    printf 'Expected the installer to re-prompt only the incorrect field: %s\n' "$prompt" >&2
    exit 1
  }
done
APP_ORIGIN=installer.example.com expect_failure --directory "$test_root/invalid-origin" --revision "$first"
grep -Fq 'APP_ORIGIN 无效' "$test_root/rejected.log"
ADMIN_EMAIL=invalid-email expect_failure --directory "$test_root/invalid-email" --revision "$first"
grep -Fq 'ADMIN_EMAIL 无效' "$test_root/rejected.log"
[[ $(wc -l < "$INSTALLER_TEST_LOG") -eq 6 ]]

expect_failure --directory "$test_root/invalid-image" --revision "$first" --image ghcr.io/forcemind/deptflow:latest
export INSTALLER_EXPECTED_IMAGE="ghcr.io/forcemind/deptflow@sha256:$(printf '%064d' 1)"
expect_failure --directory "$test_root/invalid-image" --revision dev --image "$INSTALLER_EXPECTED_IMAGE"
bash "$installer" --directory "$test_root/with-image" --revision "$first" --image "$INSTALLER_EXPECTED_IMAGE"
[[ $(wc -l < "$INSTALLER_TEST_LOG") -eq 7 ]]
printf '%s\n' 'Installer contract passed: visible prompts, pinned release and image dispatch, origin verification, fast-forward update and mirror failover.'
