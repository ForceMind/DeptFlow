#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
cd -- "$(pwd -P)"
[[ $# -ge 2 && $2 =~ ^[0-9a-f]{64}$ ]] || exit 2
case $1 in
  start|stop|restart|backup|cleanup-rehearsal) [[ $# == 2 ]] ;;
  verify-backup|rehearse-restore) [[ $# == 3 && $3 =~ ^[0-9a-f]{64}$ ]] ;;
  *) exit 2 ;;
esac
action=$1
job_id=$2
env_file="$PWD/.local/server/deploy.env"
[[ -f $env_file && ! -L $env_file ]] || exit 1
exec 9>".local/server/deploy.lock"
flock -n 9
project=$(sed -n 's/^DEPLOY_PROJECT=//p' "$env_file")
checkout_id=$(printf '%s' "$PWD" | sha256sum | cut -d ' ' -f 1)
[[ $project =~ ^[a-z0-9][a-z0-9_-]*$ ]]
grep -Fxq "DEPLOY_CHECKOUT_ID=$checkout_id" "$env_file"
app_port=$(sed -n 's/^APP_PORT=//p' "$env_file")
[[ $app_port =~ ^[0-9]{4,5}$ ]]
release_image=$(sed -n 's/^DEPLOY_RELEASE_IMAGE=//p' "$env_file")
image=$(sed -n 's/^DEPLOY_IMAGE=//p' "$env_file")
project_lock=$(printf '%s' "$project" | sha256sum | cut -d ' ' -f 1)
exec 8>>"/tmp/deptflow-project-$project_lock.lock"
flock -n 8
rehearsal_name="deptflow-rehearsal-${checkout_id:0:12}-$job_id"
remove_rehearsal() {
  local id
  id=$(docker ps -aq --no-trunc --filter "label=io.deptflow.checkout=$checkout_id" \
    --filter "label=io.deptflow.rehearsal=$job_id") || return 1
  [[ -n $id ]] || return 0
  [[ $id =~ ^[a-f0-9]{64}$ && $(docker inspect --format '{{.Name}} {{.HostConfig.NetworkMode}}' "$id") == "/$rehearsal_name none" ]] || return 1
  docker rm -f "$id" >/dev/null
}
if [[ $action == cleanup-rehearsal ]]; then
  remove_rehearsal
  exit
fi
source scripts/deploy-ownership.sh
assert_deployment_ownership

deployed_container() {
  local service=$1 id
  id=$(docker ps -aq --no-trunc --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$service")
  [[ $id =~ ^[a-f0-9]{64}$ ]]
  [[ $(docker inspect --format '{{index .Config.Labels "io.deptflow.checkout"}}' "$id") == "$checkout_id" ]]
  printf '%s\n' "$id"
}
app=$(deployed_container app)
db=$(deployed_container db)
mapping=$(docker inspect --format '{{range (index .HostConfig.PortBindings "3000/tcp")}}{{println .HostIp .HostPort}}{{end}}' "$app")
[[ $mapping == "127.0.0.1 $app_port" ]]
[[ $(docker inspect --format '{{len .HostConfig.PortBindings}}' "$app") == 1 ]]
[[ $(docker inspect --format '{{len .HostConfig.PortBindings}}' "$db") == 0 ]]
[[ $(docker inspect --format '{{.Config.Image}}' "$app") == "${release_image:-$image}" ]]

wait_healthy() {
  local stop_at=$((SECONDS + 120)) health
  while (( SECONDS < stop_at )); do
    health=$(docker inspect --format '{{.State.Running}} {{.State.Health.Status}}' "$1")
    [[ $health == 'true healthy' ]] && return 0
    [[ $health == true\ * ]] || return 1
    sleep 2
  done
  return 1
}

if [[ $action == backup ]]; then
  source scripts/deploy-ops.sh
  DEPTFLOW_OPS_JOB_ID=$2
  DEPTFLOW_OPS_EXPECTED_SHA=$(git rev-parse --verify HEAD)
  mkdir -p -m 0700 -- "$ops_dir/backups"
  ops_save_recovery_point
  exit
fi
if [[ $action == verify-backup || $action == rehearse-restore ]]; then
  source scripts/ops-backup-check.sh
  validate_recovery_point "$3" || exit 3
  db_image=$(docker inspect --format '{{.Image}}' "$db")
  [[ $db_image =~ ^sha256:[a-f0-9]{64}$ ]]
  trap remove_rehearsal EXIT
  check_recovery_point
  exit
fi
if [[ $action != start ]]; then
  docker stop "$app" >/dev/null
  docker stop "$db" >/dev/null
  [[ $(docker inspect --format '{{.State.Running}}' "$app") == false ]]
  [[ $(docker inspect --format '{{.State.Running}}' "$db") == false ]]
fi
if [[ $action != stop ]]; then
  docker start "$db" >/dev/null
  wait_healthy "$db"
  docker start "$app" >/dev/null
  wait_healthy "$app"
fi
