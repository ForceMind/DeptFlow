#!/usr/bin/env bash
# Sourced by deploy.sh after taking this checkout's lock, before any build/up.
# Only selected metadata is inspected; container environment contains secrets.
assert_deployment_ownership() {
  local container owner working config resource kind attached references service listing image_id container_image
  local -a containers=()
  listing=$(docker ps -a --filter "label=com.docker.compose.project=$project" --format '{{.ID}}') || return 1
  if [[ -n "$listing" ]]; then mapfile -t containers <<< "$listing"; fi
  for container in "${containers[@]}"; do
    owner=$(docker inspect --format '{{index .Config.Labels "io.deptflow.checkout"}}' "$container")
    working=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$container")
    config=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$container")
    service=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}' "$container")
    if [[ "$working" != "$PWD" ||
          ( "$config" != "$PWD/compose.yaml" && "$config" != "$PWD/compose.yaml,$PWD/compose-owned.yaml" ) ||
          ( "$owner" != "$checkout_id" && "$owner" != '<no value>' && -n "$owner" ) ||
          ! "$service" =~ ^(db|app|migrate|bootstrap)$ ]]; then
      printf '%s\n' 'Compose 项目中存在其他来源的容器；未接管或停止任何服务。' >&2; return 1
    fi
  done
  # Inspect expected names too: a foreign object need not have Compose labels.
  for kind in volume network; do
    local -a resources=()
    if [[ "$kind" == volume ]]; then
      listing=$(docker volume ls --filter "label=com.docker.compose.project=$project" --format '{{.Name}}') || return 1
      mapfile -t resources < <(printf '%s\n' "$listing" "${project}_postgres_data" | sed '/^$/d' | sort -u)
    else
      listing=$(docker network ls --filter "label=com.docker.compose.project=$project" --format '{{.Name}}') || return 1
      mapfile -t resources < <(printf '%s\n' "$listing" "${project}_backend" "${project}_frontend" | sed '/^$/d' | sort -u)
    fi
    for resource in "${resources[@]}"; do
      docker "$kind" inspect "$resource" >/dev/null 2>&1 || continue
      owner=$(docker "$kind" inspect --format '{{index .Labels "io.deptflow.checkout"}}' "$resource")
      if [[ "$owner" == "$checkout_id" ]]; then continue; fi
      if [[ -n "$owner" && "$owner" != '<no value>' ]]; then
        printf '%s\n' 'Compose 项目中存在其他 checkout 的卷或网络；部署已停止。' >&2; return 1
      fi
      # 0.5.0 objects lack our label. Accept only an object actually attached to
      # a container whose original checkout/config path was verified above.
      attached=false
      for container in "${containers[@]}"; do
        if [[ "$kind" == volume ]]; then
          references=$(docker inspect --format '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name}}{{end}}{{end}}' "$container")
        else
          references=$(docker inspect --format '{{range $name, $network := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$container")
        fi
        if printf '%s\n' "$references" | grep -Fxq -- "$resource"; then attached=true; break; fi
      done
      if [[ "$attached" != true ]]; then
        printf '%s\n' '发现无法证明归属的既有卷或网络；未自动收养，部署已停止。' >&2; return 1
      fi
    done
  done
  if [[ -z ${release_image:-} ]] && docker image inspect "$image" >/dev/null 2>&1; then
    owner=$(docker image inspect --format '{{index .Config.Labels "io.deptflow.checkout"}}' "$image")
    attached=false
    if [[ -f "$env_file" && ( -z "$owner" || "$owner" == '<no value>' ) ]]; then
      image_id=$(docker image inspect --format '{{.Id}}' "$image")
      for container in "${containers[@]}"; do
        container_image=$(docker inspect --format '{{.Image}}' "$container")
        if [[ "$container_image" == "$image_id" ]]; then attached=true; break; fi
      done
    fi
    if [[ "$owner" != "$checkout_id" && "$attached" != true ]]; then
      printf '%s\n' '目标镜像名已被其他来源使用；未覆盖镜像，部署已停止。' >&2; return 1
    fi
  fi
}
