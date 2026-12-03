#!/usr/bin/env bash
# Sourced only by deploy.sh. Its deployment lock is held until health is confirmed.
ops_dir="$PWD/.local/ops"

ops_phase() {
  local temporary
  [[ -n ${DEPTFLOW_OPS_JOB_ID:-} ]] || return 0
  temporary=$(mktemp "$ops_dir/progress/.phase.XXXXXXXX") || return 1
  printf '%s\n' "$1" > "$temporary" && chmod 644 "$temporary" &&
    mv -T -- "$temporary" "$ops_dir/progress/$DEPTFLOW_OPS_JOB_ID.phase" && sync -f "$ops_dir/progress"
}

ops_check_baseline() {
  local app current_image image_id current_sha digests port mapping
  [[ ${DEPTFLOW_OPS_JOB_ID:-} =~ ^[0-9a-f]{64}$ && ${DEPTFLOW_OPS_EXPECTED_SHA:-} =~ ^[0-9a-f]{40}$ &&
    ${DEPTFLOW_OPS_EXPECTED_IMAGE:-} =~ ^ghcr\.io/forcemind/deptflow@sha256:[0-9a-f]{64}$ &&
    -f $env_file && -d $ops_dir/progress && -d $ops_dir/backups && -n $release_image ]] || return 1
  [[ ! -e $ops_dir/public/recovery.json ]] || return 1
  app=$(docker ps -q --no-trunc --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=app)
  [[ $app =~ ^[0-9a-f]{64}$ ]] || return 1
  current_image=$(docker inspect --format '{{.Config.Image}}' "$app")
  image_id=$(docker inspect --format '{{.Image}}' "$app")
  current_sha=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image_id")
  digests=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$image_id")
  port=$(sed -n 's/^APP_PORT=//p' "$env_file")
  mapping=$(docker inspect --format '{{range (index .NetworkSettings.Ports "3000/tcp")}}{{println .HostIp .HostPort}}{{end}}' "$app")
  [[ $current_image == "$DEPTFLOW_OPS_EXPECTED_IMAGE" && $current_sha == "$DEPTFLOW_OPS_EXPECTED_SHA" &&
    $port =~ ^[0-9]{4,5}$ && $mapping == "127.0.0.1 $port" ]] || return 1
  printf '%s\n' "$digests" | grep -Fxq -- "$current_image"
}

ops_save_recovery_point() (
  set -euo pipefail
  local db backup target
  db=$(docker ps -q --no-trunc --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=db)
  [[ $db =~ ^[0-9a-f]{64}$ ]] || return 1
  [[ $(docker inspect --format '{{.State.Health.Status}}' "$db") == healthy ]] || return 1
  target="$ops_dir/backups/$DEPTFLOW_OPS_JOB_ID"
  [[ ! -e $target ]] || return 1
  backup=$(mktemp -d "$ops_dir/backups/.backup.XXXXXXXX")
  trap 'rm -f -- "$backup/database.dump" "$backup/deploy.env" "$backup/source.sha" "$backup/SHA256SUMS"; rmdir -- "$backup" 2>/dev/null || true' EXIT
  docker exec "$db" pg_dump -U deptflow_admin -d deptflow --format=custom > "$backup/database.dump"
  [[ -s $backup/database.dump ]]
  docker exec -i "$db" pg_restore --list < "$backup/database.dump" >/dev/null
  cp -- "$env_file" "$backup/deploy.env"
  printf '%s\n' "$DEPTFLOW_OPS_EXPECTED_SHA" > "$backup/source.sha"
  (cd -- "$backup" && sha256sum database.dump deploy.env source.sha > SHA256SUMS)
  sync -f "$backup"
  mv -T -- "$backup" "$target"
  sync -f "$ops_dir/backups"
  trap - EXIT
)
