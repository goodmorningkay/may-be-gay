#!/usr/bin/env bash
set -euo pipefail

# One-command production redeploy and rollback for may-be.gay.
# Usage:
#   ./scripts/deploy.sh                       # Fetch and deploy origin/main (auto pull, fallback build)
#   ./scripts/deploy.sh --ref HEAD            # Deploy current local commit
#   ./scripts/deploy.sh --pull                # Pull prebuilt images from registry (fail if missing)
#   ./scripts/deploy.sh --build               # Build images on VPS instead of pulling
#   ./scripts/deploy.sh --image-tag <tag>     # Override image tag (defaults to full commit SHA)
#   ./scripts/deploy.sh --backup <mode>       # auto (default), snapshot, journal, or skip
#   ./scripts/deploy.sh --skip-backup         # Alias for --backup skip
#   ./scripts/deploy.sh --with-caddy          # Force pulling/rebuilding & recreating Caddy
#   ./scripts/deploy.sh --rollback            # Roll back to the previous release on the VPS
#   ./scripts/deploy.sh --dry-run             # Show what would be deployed without making changes
#
# Note: This script is tailored to the may-be.gay production server (SSH user
# `deploy`, `/opt/may-be-gay`, Bitwarden `bws-agent` fallback, and
# `https://app.may-be.gay/api/health`). Self-hosters should adjust it for their own server.
# Release sources live under releases/; current and previous point to active/prior releases.
# Keep .env.production, secrets/, infra/postgres/, and infra/caddy/ in the deploy root.

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

REF="origin/main"
FETCH_ORIGIN=true
IMAGE_MODE="auto"
IMAGE_TAG=""
BACKUP_MODE="auto"
WITH_CADDY=false
ROLLBACK=false
DRY_RUN=false
SSH_KEY="${MBG_SSH_KEY:-$HOME/.ssh/id_ed25519}"
SSH_USER="${MBG_SSH_USER:-deploy}"
SSH_KNOWN_HOSTS="${MBG_SSH_KNOWN_HOSTS:-}"
REMOTE_DIR="/opt/may-be-gay"
IMAGE_PREFIX="${MBG_IMAGE_PREFIX:-ghcr.io/goodmorningkay/may-be-gay}"
BWS_AGENT="${BWS_AGENT:-$HOME/.local/bin/bws-agent}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ref)
      REF="${2:?--ref requires a git ref}"
      FETCH_ORIGIN=false
      shift 2
      ;;
    --pull)
      IMAGE_MODE="pull"
      shift
      ;;
    --build)
      IMAGE_MODE="build"
      shift
      ;;
    --image-tag)
      IMAGE_TAG="${2:?--image-tag requires a tag}"
      shift 2
      ;;
    --backup)
      BACKUP_MODE="${2:?--backup requires auto, snapshot, journal, or skip}"
      case "$BACKUP_MODE" in
        auto|snapshot|journal|skip) ;;
        *)
          echo "Invalid --backup mode: $BACKUP_MODE (expected auto, snapshot, journal, or skip)" >&2
          exit 1
          ;;
      esac
      shift 2
      ;;
    --skip-backup)
      BACKUP_MODE="skip"
      shift
      ;;
    --with-caddy)
      WITH_CADDY=true
      shift
      ;;
    --rollback)
      ROLLBACK=true
      FETCH_ORIGIN=false
      shift
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    -h|--help)
      sed -n '3,16p' "$0" | sed 's/^# \?//'
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ "$ROLLBACK" == false ]]; then
  if [[ "$FETCH_ORIGIN" == true ]]; then
    echo "==> Fetching origin/main..."
    git fetch origin main --quiet
  fi

  COMMIT_FULL_SHA="$(git rev-parse "${REF}^{commit}")"
  COMMIT_SHA="$(git rev-parse --short "$COMMIT_FULL_SHA")"
  COMMIT_SUBJECT="$(git log -1 --format=%s "$COMMIT_FULL_SHA")"
  if [[ -z "$IMAGE_TAG" ]]; then
    IMAGE_TAG="$COMMIT_FULL_SHA"
  fi
  HAS_LASTFM=false
  if git cat-file -e "${COMMIT_FULL_SHA}:services/lastfm/Dockerfile" 2>/dev/null; then
    HAS_LASTFM=true
  fi

  echo "==> Target ref: ${REF} (${COMMIT_SHA} — ${COMMIT_SUBJECT})"
  echo "==> Image mode: ${IMAGE_MODE} (${IMAGE_PREFIX}-*:${IMAGE_TAG})"
  echo "==> Backup mode: ${BACKUP_MODE}"
  echo "==> Force Caddy update: ${WITH_CADDY}"
else
  COMMIT_FULL_SHA=""
  COMMIT_SHA="rollback"
  HAS_LASTFM=false
  echo "==> Action: rollback to previous release on ${REMOTE_DIR}"
fi

if [[ "$DRY_RUN" == true ]]; then
  echo "==> Dry run complete; no changes made."
  exit 0
fi

verify_public_health() {
  local health_code
  if ! health_code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 https://app.may-be.gay/api/health)" || [[ "$health_code" != 200 ]]; then
    echo "Error: public health check failed (HTTP ${health_code:-unavailable})." >&2
    return 1
  fi
  echo "==> https://app.may-be.gay/api/health -> HTTP ${health_code}"
}

deploy_with_ip() {
  local server_ip="${MBG_SERVER_IP:?MBG_SERVER_IP not set}"
  local ssh_dir=""
  ssh_dir="$(mktemp -d)"
  local control_path="${ssh_dir}/ctrl"
  local remote="${SSH_USER}@${server_ip}"
  local -a ssh_opts=(
    -i "$SSH_KEY"
    -o BatchMode=yes
    -o ConnectTimeout=10
    -o ControlMaster=auto
    -o "ControlPath=${control_path}"
    -o ControlPersist=60
  )
  if [[ -n "$SSH_KNOWN_HOSTS" ]]; then
    ssh_opts+=(-o StrictHostKeyChecking=yes -o "UserKnownHostsFile=${SSH_KNOWN_HOSTS}")
  fi

  local remote_docker_cfg=""
  cleanup_ssh() {
    if [[ -n "${remote_docker_cfg:-}" ]]; then
      ssh -o "ControlPath=${control_path}" "$remote" \
        "rm -rf $(printf '%q' "$remote_docker_cfg")" >/dev/null 2>&1 || true
    fi
    if [[ -n "${ssh_dir:-}" ]]; then
      ssh -o "ControlPath=${control_path}" -O exit "$remote" >/dev/null 2>&1 || true
      rm -rf "$ssh_dir"
    fi
  }
  trap cleanup_ssh EXIT

  if [[ "$ROLLBACK" == true ]]; then
    local rollback_cmd
    printf -v rollback_cmd 'bash -s -- %q' "$REMOTE_DIR"
    ssh "${ssh_opts[@]}" "$remote" "$rollback_cmd" <<'REMOTE_ROLLBACK'
set -euo pipefail
rollback_remote() {
  local root="$1"
  exec 9>"$root/deploy.lock"
  flock 9

  if [[ ! -L "$root/previous" ]] && [[ ! -d "$root/previous" ]]; then
    echo "Error: no previous release symlink found at $root/previous." >&2
    exit 1
  fi
  local previous current=""
  previous="$(readlink -f "$root/previous")"
  if [[ ! -f "$previous/compose.prod.yaml" ]] || [[ ! -f "$previous/.image-tag" ]]; then
    echo "Error: previous release at $previous is missing compose.prod.yaml or .image-tag." >&2
    exit 1
  fi
  if [[ -e "$root/current" ]]; then
    current="$(readlink -f "$root/current")"
  fi
  if [[ "$previous" == "$current" ]]; then
    echo "Error: previous release already equals current ($current)." >&2
    exit 1
  fi

  local prev_tag
  prev_tag="$(<"$previous/.image-tag")"
  export POSTGRES_BOOTSTRAP_DIR="$root/infra/postgres"
  export DEPLOY_SECRETS_DIR="$root/secrets"
  export CADDY_CONFIG_DIR="$root/infra/caddy"
  export IMAGE_TAG="$prev_tag"
  if [[ -f "$previous/.image-prefix" ]]; then
    export MBG_IMAGE_PREFIX="$(<"$previous/.image-prefix")"
  fi

  install -d "$CADDY_CONFIG_DIR"
  local caddyfile_changed=false
  if [[ -f "$previous/infra/caddy/Caddyfile.prod" ]] && ! cmp -s "$previous/infra/caddy/Caddyfile.prod" "$CADDY_CONFIG_DIR/Caddyfile.prod" 2>/dev/null; then
    cp "$previous/infra/caddy/Caddyfile.prod" "$CADDY_CONFIG_DIR/Caddyfile.prod"
    caddyfile_changed=true
  fi

  local -a compose up_services
  compose=(docker compose --project-name may-be-gay --env-file "$root/.env.production" -f "$previous/compose.prod.yaml")
  up_services=(app worker)
  if [[ -f "$previous/services/lastfm/Dockerfile" ]]; then
    up_services+=(lastfm)
  fi
  if [[ "$caddyfile_changed" == true ]]; then
    up_services+=(caddy)
  fi

  echo "==> 1/3 Rolling back to ${previous} (tag ${prev_tag})..."
  if ! "${compose[@]}" up -d --no-build --no-deps --remove-orphans --wait --wait-timeout 120 "${up_services[@]}" </dev/null; then
    "${compose[@]}" ps -a </dev/null || true
    exit 1
  fi
  if [[ "$caddyfile_changed" == true ]]; then
    "${compose[@]}" restart caddy </dev/null
  fi

  echo "==> 2/3 Swapping current/previous release symlinks..."
  if [[ -n "$current" && -d "$current" ]]; then
    ln -s "$current" "$previous/.prev-release"
    mv -Tf "$previous/.prev-release" "$root/previous"
  fi
  ln -s "$previous" "$previous/.active-release"
  mv -Tf "$previous/.active-release" "$root/current"

  echo "==> 3/3 Verifying operations health..."
  "${compose[@]}" exec -T worker node --conditions=react-server --import tsx scripts/check-operations.ts </dev/null
}
rollback_remote "$@"
REMOTE_ROLLBACK
    verify_public_health
    echo "==> Rolled back successfully!"
    return 0
  fi

  echo "==> 1/5 Staging ${COMMIT_SHA} in a clean release directory..."
  local release
  release="$(ssh "${ssh_opts[@]}" "$remote" \
    "mkdir -p ${REMOTE_DIR}/releases && mktemp -d ${REMOTE_DIR}/releases/${COMMIT_SHA}.XXXXXX")"
  [[ "$release" == "${REMOTE_DIR}/releases/${COMMIT_SHA}."* && "$release" =~ ^[a-zA-Z0-9/._-]+$ ]]
  git archive --format=tar.gz "$COMMIT_FULL_SHA" | ssh "${ssh_opts[@]}" "$remote" \
    "tar -xzf - -C '${release}' && ln -s '${REMOTE_DIR}/secrets' '${release}/secrets'"

  if [[ -n "${MBG_GHCR_USER:-}" && -n "${MBG_GHCR_TOKEN:-}" ]]; then
    remote_docker_cfg="$(printf '%s\n' "$MBG_GHCR_TOKEN" | ssh "${ssh_opts[@]}" "$remote" \
      "cfg=\$(mktemp -d) && chmod 700 \"\$cfg\" && docker --config \"\$cfg\" login ghcr.io -u $(printf '%q' "$MBG_GHCR_USER") --password-stdin >/dev/null && printf '%s\n' \"\$cfg\"")"
  fi

  local command
  printf -v command 'bash -s -- %q %q %q %q %q %q %q %q %q %q' \
    "$REMOTE_DIR" "$release" "$BACKUP_MODE" "$IMAGE_MODE" "$IMAGE_PREFIX" "$IMAGE_TAG" "$COMMIT_SHA" "$WITH_CADDY" "$HAS_LASTFM" "$remote_docker_cfg"

  ssh "${ssh_opts[@]}" "$remote" "$command" <<'REMOTE'
set -euo pipefail

service_running() {
  local compose_file="$1"
  local svc="$2"
  local cid
  cid="$("${BASE_COMPOSE[@]}" -f "$compose_file" ps -q "$svc" 2>/dev/null || true)"
  [[ -n "$cid" ]] && [[ "$(docker inspect -f '{{.State.Running}}' "$cid" 2>/dev/null || echo false)" == "true" ]]
}

paths_differ() {
  local dir_a="$1"
  local dir_b="$2"
  shift 2
  local p
  for p in "$@"; do
    if [[ -e "$dir_a/$p" || -e "$dir_b/$p" ]]; then
      if [[ ! -e "$dir_a/$p" || ! -e "$dir_b/$p" ]]; then
        return 0
      fi
      if ! diff -qr "$dir_a/$p" "$dir_b/$p" >/dev/null 2>&1; then
        return 0
      fi
    fi
  done
  return 1
}

deploy_remote() {
  local root="$1"
  local release="$2"
  local backup_mode="$3"
  local image_mode="$4"
  local image_prefix="$5"
  local image_tag="$6"
  local commit_sha="$7"
  local with_caddy="$8"
  local has_lastfm="$9"
  local remote_docker_cfg="${10}"

  cleanup_docker_cfg() {
    if [[ -n "${remote_docker_cfg:-}" ]]; then
      rm -rf "$remote_docker_cfg"
    fi
  }
  trap cleanup_docker_cfg EXIT

  if [[ -n "$remote_docker_cfg" ]]; then
    export DOCKER_CONFIG="$remote_docker_cfg"
  fi

  exec 9>"$root/deploy.lock"
  flock 9

  export POSTGRES_BOOTSTRAP_DIR="$root/infra/postgres"
  export DEPLOY_SECRETS_DIR="$root/secrets"
  export CADDY_CONFIG_DIR="$root/infra/caddy"
  export MBG_IMAGE_PREFIX="$image_prefix"
  export IMAGE_TAG="$image_tag"
  export DOCKER_BUILDKIT=1
  export COMPOSE_DOCKER_CLI_BUILD=1

  install -d "$POSTGRES_BOOTSTRAP_DIR" "$CADDY_CONFIG_DIR"
  local file
  for file in bootstrap.sh bootstrap.sql; do
    if [[ -f "$release/infra/postgres/$file" ]] && ! cmp -s "$release/infra/postgres/$file" "$POSTGRES_BOOTSTRAP_DIR/$file" 2>/dev/null; then
      cp "$release/infra/postgres/$file" "$POSTGRES_BOOTSTRAP_DIR/$file"
    fi
  done

  local caddyfile_changed=false
  if [[ -f "$release/infra/caddy/Caddyfile.prod" ]] && ! cmp -s "$release/infra/caddy/Caddyfile.prod" "$CADDY_CONFIG_DIR/Caddyfile.prod" 2>/dev/null; then
    cp "$release/infra/caddy/Caddyfile.prod" "$CADDY_CONFIG_DIR/Caddyfile.prod"
    caddyfile_changed=true
  fi

  BASE_COMPOSE=(docker compose --project-name may-be-gay --env-file "$root/.env.production")
  local active="" active_compose="$root/compose.prod.yaml"
  if [[ -f "$root/current/compose.prod.yaml" ]]; then
    active="$(readlink -f "$root/current")"
    active_compose="$active/compose.prod.yaml"
  elif [[ -f "$root/compose.prod.yaml" ]]; then
    active="$root"
  fi

  local migrations_changed=true
  local app_changed=true
  local worker_changed=true
  local lastfm_changed="$has_lastfm"
  local caddy_image_changed="$with_caddy"

  if [[ -n "$active" && -d "$active/drizzle" ]]; then
    if ! paths_differ "$active" "$release" drizzle; then
      migrations_changed=false
    fi
  fi

  if [[ -n "$active" ]] && service_running "$active_compose" app; then
    if ! paths_differ "$active" "$release" Dockerfile package.json package-lock.json tsconfig.json next.config.ts next-env.d.ts services/lastfm/server.mts src; then
      app_changed=false
    fi
  fi

  if [[ -n "$active" ]] && service_running "$active_compose" worker; then
    if ! paths_differ "$active" "$release" Dockerfile package.json package-lock.json tsconfig.json src/domain src/server scripts drizzle; then
      worker_changed=false
    fi
  fi

  if [[ "$has_lastfm" == true && -n "$active" && -d "$active/services/lastfm" ]] && service_running "$active_compose" lastfm; then
    if ! paths_differ "$active" "$release" services/lastfm; then
      lastfm_changed=false
    fi
  fi

  if [[ "$with_caddy" == false ]]; then
    if [[ -z "$active" ]] || ! service_running "$active_compose" caddy || paths_differ "$active" "$release" infra/caddy/Dockerfile.prod; then
      caddy_image_changed=true
    fi
  fi

  local -a all_services=(app worker)
  if [[ "$has_lastfm" == true ]]; then
    all_services+=(lastfm)
  fi
  all_services+=(caddy)

  local -a pull_services=("${all_services[@]}")

  local -a build_services=()
  if [[ "$app_changed" == true ]]; then
    build_services+=(app)
  fi
  if [[ "$worker_changed" == true || "$migrations_changed" == true ]]; then
    build_services+=(worker)
  fi
  if [[ "$lastfm_changed" == true ]]; then
    build_services+=(lastfm)
  fi
  if [[ "$caddy_image_changed" == true ]]; then
    build_services+=(caddy)
  fi

  local -a up_services=()
  if [[ -n "$active" ]] && paths_differ "$active" "$release" compose.prod.yaml; then
    up_services=("${all_services[@]}")
  else
    if [[ "$app_changed" == true ]]; then
      up_services+=(app)
    fi
    if [[ "$worker_changed" == true ]]; then
      up_services+=(worker)
    fi
    if [[ "$lastfm_changed" == true ]]; then
      up_services+=(lastfm)
    fi
    if [[ "$caddy_image_changed" == true || "$caddyfile_changed" == true ]]; then
      up_services+=(caddy)
    fi
  fi

  local effective_backup="$backup_mode"
  if [[ "$effective_backup" == "auto" ]]; then
    if [[ "$migrations_changed" == true ]]; then
      effective_backup="snapshot"
    else
      effective_backup="journal"
    fi
  fi

  if [[ "$effective_backup" != "skip" ]] && [[ -n "$active" ]] && service_running "$active_compose" worker; then
    echo "==> 2/5 Taking pre-deploy ${effective_backup} backup on VPS..."
    local -a backup_args=(node --conditions=react-server --import tsx scripts/backup.ts --wait-lock)
    if [[ "$effective_backup" == "journal" ]]; then
      backup_args=(node --conditions=react-server --import tsx scripts/backup.ts --journal --wait-lock)
    fi
    "${BASE_COMPOSE[@]}" -f "$active_compose" exec -T worker "${backup_args[@]}" </dev/null
  else
    echo "==> 2/5 Skipping pre-deploy backup (mode=${effective_backup})."
  fi

  local -a compose=("${BASE_COMPOSE[@]}" -f "$release/compose.prod.yaml")
  local built_on_vps=false

  if [[ "$image_mode" == "pull" ]]; then
    echo "==> 3/5 Pulling prebuilt images (${pull_services[*]})..."
    "${compose[@]}" pull "${pull_services[@]}" </dev/null
  elif [[ "$image_mode" == "auto" ]]; then
    echo "==> 3/5 Pulling prebuilt images (${pull_services[*]})..."
    if ! "${compose[@]}" pull "${pull_services[@]}" </dev/null; then
      echo "==>     Prebuilt images unavailable; falling back to VPS build..."
      image_mode="build"
    fi
  fi

  if [[ "$image_mode" == "build" ]]; then
    built_on_vps=true
    if [[ ${#build_services[@]} -gt 0 ]]; then
      echo "==> 3/5 Building changed images (${build_services[*]}) on VPS..."
      "${compose[@]}" build "${build_services[@]}" </dev/null
    else
      echo "==> 3/5 No service images changed; skipping build."
    fi
    local svc cid img_id
    for svc in "${all_services[@]}"; do
      if ! docker image inspect "${image_prefix}-${svc}:${image_tag}" >/dev/null 2>&1; then
        cid="$("${BASE_COMPOSE[@]}" -f "$active_compose" ps -q "$svc" 2>/dev/null || true)"
        if [[ -n "$cid" ]]; then
          img_id="$(docker inspect -f '{{.Image}}' "$cid" 2>/dev/null || true)"
          if [[ -n "$img_id" ]]; then
            docker tag "$img_id" "${image_prefix}-${svc}:${image_tag}"
          fi
        fi
      fi
    done
  fi

  echo "==> 4/5 Running database migrations and updating changed services..."
  if [[ "$migrations_changed" == true ]]; then
    "${compose[@]}" up -d --no-build --wait db </dev/null
    "${compose[@]}" run -T --rm migrate </dev/null
  else
    echo "==>     No new migrations in drizzle/; skipping migrate."
  fi

  if [[ ${#up_services[@]} -gt 0 ]]; then
    echo "==>     Updating services: ${up_services[*]}"
    if ! "${compose[@]}" up -d --no-build --no-deps --remove-orphans --wait --wait-timeout 120 "${up_services[@]}" </dev/null; then
      "${compose[@]}" ps -a </dev/null || true
      exit 1
    fi
    if [[ "$caddyfile_changed" == true && "$caddy_image_changed" == false ]]; then
      "${compose[@]}" restart caddy </dev/null
    fi
  else
    echo "==>     No service containers needed updates."
  fi

  printf '%s\n' "$image_tag" > "$release/.image-tag"
  printf '%s\n' "$image_prefix" > "$release/.image-prefix"
  printf '%s\n' "$commit_sha" > "$release/.commit-sha"

  if [[ -n "$active" && "$active" != "$release" && "$active" != "$root" ]]; then
    ln -s "$active" "$release/.prev-release"
    mv -Tf "$release/.prev-release" "$root/previous"
  fi
  ln -s "$release" "$release/.active-release"
  mv -Tf "$release/.active-release" "$root/current"

  echo "==> 5/5 Verifying operations health..."
  "${compose[@]}" exec -T worker node --conditions=react-server --import tsx scripts/check-operations.ts </dev/null

  # Prune old release directories not referenced by current, previous, or active container mounts.
  local -a mounted_releases=()
  local running_ids mount_src rel_dir
  running_ids="$(docker ps -q --filter "label=com.docker.compose.project=may-be-gay" 2>/dev/null || true)"
  if [[ -n "$running_ids" ]]; then
    while IFS= read -r mount_src; do
      if [[ "$mount_src" == "$root/releases/"* ]]; then
        rel_dir="${mount_src#"$root/releases/"}"
        rel_dir="$root/releases/${rel_dir%%/*}"
        mounted_releases+=("$rel_dir")
      fi
    done < <(docker inspect -f '{{range .Mounts}}{{.Source}}{{"\n"}}{{end}}' $running_ids 2>/dev/null || true)
  fi

  local keep_count=0 prev_path=""
  if [[ -e "$root/previous" ]]; then
    prev_path="$(readlink -f "$root/previous")"
  fi
  while IFS= read -r rel_dir; do
    [[ -z "$rel_dir" ]] && continue
    if [[ "$rel_dir" == "$release" || "$rel_dir" == "$prev_path" ]]; then
      continue
    fi
    local is_mounted=false m
    for m in "${mounted_releases[@]+"${mounted_releases[@]}"}"; do
      if [[ "$m" == "$rel_dir" ]]; then
        is_mounted=true
        break
      fi
    done
    if [[ "$is_mounted" == true ]]; then
      continue
    fi
    keep_count=$((keep_count + 1))
    if [[ $keep_count -gt 3 ]]; then
      rm -rf "$rel_dir"
    fi
  done < <(ls -1dt "$root/releases/"* 2>/dev/null || true)

  docker image prune -f >/dev/null 2>&1 || true
  if [[ "$built_on_vps" == true ]]; then
    docker builder prune -f --keep-storage=4GB >/dev/null 2>&1 || true
  fi
}

deploy_remote "$@"
REMOTE

  verify_public_health
  echo "==> Deployed ${COMMIT_SHA} successfully!"
}

if [[ -n "${MBG_SERVER_IP:-}" ]]; then
  deploy_with_ip
else
  if [[ ! -x "$BWS_AGENT" ]]; then
    echo "Error: MBG_SERVER_IP is unset and ${BWS_AGENT} is not executable." >&2
    exit 1
  fi
  SECRET_ID="$("$BWS_AGENT" list | jq -r '.[] | select(.key == "MBG-PROD-SERVER") | .id' | head -n1)"
  if [[ -z "$SECRET_ID" ]]; then
    echo "Error: Could not find MBG-PROD-SERVER in Bitwarden." >&2
    exit 1
  fi
  export -f deploy_with_ip verify_public_health
  export REF COMMIT_FULL_SHA COMMIT_SHA SSH_KEY SSH_USER SSH_KNOWN_HOSTS REMOTE_DIR
  export IMAGE_MODE IMAGE_PREFIX IMAGE_TAG BACKUP_MODE WITH_CADDY ROLLBACK HAS_LASTFM
  exec "$BWS_AGENT" run --secret "$SECRET_ID" MBG_SERVER_IP -- bash -c '
    set -euo pipefail
    deploy_with_ip
  '
fi
