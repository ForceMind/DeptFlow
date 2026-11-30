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
mkdir -p "$test_root/bin" "$test_root/source/scripts"
"$INSTALLER_REAL_GIT" init --quiet -b dev "$test_root/source"
"$INSTALLER_REAL_GIT" -C "$test_root/source" config user.name 'Installer CI'
"$INSTALLER_REAL_GIT" -C "$test_root/source" config user.email installer-ci@example.com
printf '.local/\n' > "$test_root/source/.gitignore"
cat > "$test_root/source/scripts/deploy.sh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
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
  if [[ $fetch == true && ${args[index]} == origin ]]; then
    args[index]=$INSTALLER_FIXTURE_SOURCE
    break
  fi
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
target="$test_root/installed"
# Exercise process substitution, fixed release, metadata and deployment dispatch.
bash <(cat "$installer") --directory "$target" --revision v0.0.1
[[ $(git -C "$target" rev-parse HEAD) == "$first" ]]
[[ $(stat -c '%a' "$target/scripts/deploy.sh") == 644 ]]
[[ $(git -C "$target" remote get-url origin) == https://github.com/ForceMind/DeptFlow.git ]]
cp "$target/.local/server/deploy.env" "$test_root/config-before"
bash "$installer" --directory "$target"
[[ $(git -C "$target" rev-parse HEAD) == "$second" ]]
cmp "$test_root/config-before" "$target/.local/server/deploy.env"
# Auto-detect the current same-origin repository without needing HOME or a path.
(cd "$target" && bash "$installer" --revision "$second")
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
expect_failure --directory "$target"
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
printf '%s\n' 'Installer contract passed: process substitution, pinned release/SHA, fast-forward update, configuration preservation, auto-detection and unsafe-target rejection.'
