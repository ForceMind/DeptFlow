#!/usr/bin/env bash
# Sourced after instance ownership and deploy locks have been checked.
validate_recovery_point() {
  local file
  backup="$PWD/.local/ops/backups/$1"
  [[ -d $backup && ! -L $backup && ! -L $PWD/.local/ops/backups ]] || return 1
  for file in database.dump deploy.env source.sha SHA256SUMS; do
    [[ -f "$backup/$file" && ! -L "$backup/$file" ]] || return 1
  done
  [[ $(stat -c %s -- "$backup/SHA256SUMS") -lt 512 && $(stat -c %s -- "$backup/source.sha") == 41 &&
     $(stat -c %s -- "$backup/deploy.env") -le 65536 && -s "$backup/database.dump" ]] || return 1
  grep -Exq '[a-f0-9]{40}' "$backup/source.sha" || return 1
  grep -Fxq "DEPLOY_CHECKOUT_ID=$checkout_id" "$backup/deploy.env" || return 1
  grep -Fxq "DEPLOY_PROJECT=$project" "$backup/deploy.env" || return 1
  (cd -- "$backup" && sha256sum database.dump deploy.env source.sha | cmp -s SHA256SUMS -)
}

check_recovery_point() {
  local stop_at ready=
  local -a isolation=(--rm --pull=never --name "$rehearsal_name" --network none
    --label "io.deptflow.checkout=$checkout_id" --label "io.deptflow.rehearsal=$job_id"
    --security-opt no-new-privileges --log-driver none --pids-limit 96 --cpus 1 --memory 1200m
    --tmpfs /var/lib/postgresql/data:rw,nosuid,nodev,size=768m)
  if [[ $action == verify-backup ]]; then
    docker run "${isolation[@]}" --read-only --entrypoint pg_restore -i "$db_image" --list < "$backup/database.dump" >/dev/null || return 3
    return 0
  fi
  docker run "${isolation[@]}" -d -e POSTGRES_HOST_AUTH_METHOD=trust \
    -e POSTGRES_USER=deptflow_admin -e POSTGRES_DB=deptflow "$db_image" \
    postgres -c shared_buffers=32MB -c max_connections=20 >/dev/null
  stop_at=$((SECONDS + 60))
  while (( SECONDS < stop_at )); do
    # Test TCP inside the isolated container. The entrypoint's temporary server accepts only sockets.
    if docker exec "$rehearsal_name" pg_isready -q -h 127.0.0.1 -U deptflow_admin -d deptflow; then
      ready=1
      break
    fi
    sleep 2
  done
  [[ $ready == 1 ]]
  docker exec -i "$rehearsal_name" pg_restore --single-transaction --exit-on-error --no-owner --no-privileges \
    -U deptflow_admin -d deptflow < "$backup/database.dump"
  [[ $(docker exec "$rehearsal_name" psql -XAt -v ON_ERROR_STOP=1 -U deptflow_admin -d deptflow -c \
    "SELECT EXISTS (SELECT 1 FROM schema_migrations) AND EXISTS (SELECT 1 FROM org_members WHERE role='admin') AND to_regclass('public.workspaces') IS NOT NULL AND to_regclass('public.report_revisions') IS NOT NULL") == t ]]
}
