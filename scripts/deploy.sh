#!/usr/bin/env bash
set -euo pipefail

# One-command production redeploy for may-be.gay.
# Usage:
#   ./scripts/deploy.sh                  # Fetch and deploy origin/main
#   ./scripts/deploy.sh --ref HEAD       # Deploy current local commit
#   ./scripts/deploy.sh --with-caddy     # Also rebuild & restart Caddy
#   ./scripts/deploy.sh --skip-backup    # Skip pre-deploy encrypted snapshot
#   ./scripts/deploy.sh --dry-run        # Show what would be deployed
#
# Note: This script is tailored to the may-be.gay production server (SSH user
# `deploy`, `/opt/may-be-gay`, Bitwarden `bws-agent` fallback, and
# `https://app.may-be.gay/api/health`). Self-hosters should adjust it for their own server.
# Release sources live under releases/; current points to the active Compose file.
# Keep .env.production, secrets/, and infra/postgres/ in the deploy root; retain releases used by other bind mounts.

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

REF="origin/main"
FETCH_ORIGIN=true
WITH_CADDY=false
SKIP_BACKUP=false
DRY_RUN=false
SSH_KEY="${MBG_SSH_KEY:-$HOME/.ssh/id_ed25519}"
SSH_USER="${MBG_SSH_USER:-deploy}"
REMOTE_DIR="/opt/may-be-gay"
BWS_AGENT="${BWS_AGENT:-$HOME/.local/bin/bws-agent}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ref)
      REF="${2:?--ref requires a git ref}"
      FETCH_ORIGIN=false
      shift 2
      ;;
    --with-caddy)
      WITH_CADDY=true
      shift
      ;;
    --skip-backup)
      SKIP_BACKUP=true
      shift
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    -h|--help)
      sed -n '3,10p' "$0" | sed 's/^# \?//'
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ "$FETCH_ORIGIN" == true ]]; then
  echo "==> Fetching origin/main..."
  git fetch origin main --quiet
fi

COMMIT_SHA="$(git rev-parse --short "$REF")"
COMMIT_SUBJECT="$(git log -1 --format=%s "$REF")"

BUILD_SERVICES=(migrate app worker)
UP_SERVICES=(app worker)
if git cat-file -e "${REF}:services/lastfm/Dockerfile" 2>/dev/null; then
  BUILD_SERVICES+=(lastfm)
  UP_SERVICES+=(lastfm)
fi
if [[ "$WITH_CADDY" == true ]]; then
  BUILD_SERVICES+=(caddy)
  UP_SERVICES+=(caddy)
fi

echo "==> Target ref: ${REF} (${COMMIT_SHA} — ${COMMIT_SUBJECT})"
echo "==> Services to rebuild: ${BUILD_SERVICES[*]}"
echo "==> Pre-deploy backup: $([[ "$SKIP_BACKUP" == true ]] && echo skipped || echo enabled)"

if [[ "$DRY_RUN" == true ]]; then
  echo "==> Dry run complete; no changes made."
  exit 0
fi

deploy_with_ip() {
  local server_ip="${MBG_SERVER_IP:?MBG_SERVER_IP not set}"
  local ssh_opts=(-i "$SSH_KEY" -o BatchMode=yes -o ConnectTimeout=10)
  local remote="${SSH_USER}@${server_ip}"
  local release command

  echo "==> 1/5 Staging ${COMMIT_SHA} in a clean release directory..."
  release="$(ssh "${ssh_opts[@]}" "$remote" \
    "mkdir -p ${REMOTE_DIR}/releases && mktemp -d ${REMOTE_DIR}/releases/${COMMIT_SHA}.XXXXXX")"
  [[ "$release" == "${REMOTE_DIR}/releases/${COMMIT_SHA}."* && "$release" =~ ^[a-zA-Z0-9/._-]+$ ]]
  git archive --format=tar "$REF" | ssh "${ssh_opts[@]}" "$remote" \
    "tar -xf - -C '${release}' && ln -s '${REMOTE_DIR}/secrets' '${release}/secrets'"

  printf -v command 'bash -s -- %q %q %q %q %q' "$REMOTE_DIR" "$release" "$SKIP_BACKUP" "${BUILD_SERVICES[*]}" "${UP_SERVICES[*]}"
  ssh "${ssh_opts[@]}" "$remote" "$command" <<'REMOTE'
set -euo pipefail
deploy_remote() {
  local root="$1"
  local release="$2"
  local skip_backup="$3"
  local -a build_services up_services compose
  local file active
  read -ra build_services <<< "$4"
  read -ra up_services <<< "$5"
  exec 9>"$root/deploy.lock"
  flock 9

  export POSTGRES_BOOTSTRAP_DIR="$root/infra/postgres"
  install -d "$POSTGRES_BOOTSTRAP_DIR"
  for file in bootstrap.sh bootstrap.sql; do
    if [[ -f "$release/infra/postgres/$file" ]] && ! cmp -s "$release/infra/postgres/$file" "$POSTGRES_BOOTSTRAP_DIR/$file" 2>/dev/null; then
      cp "$release/infra/postgres/$file" "$POSTGRES_BOOTSTRAP_DIR/$file"
    fi
  done

  compose=(docker compose --project-name may-be-gay --env-file "$root/.env.production")
  active="$root"
  if [[ -f "$root/current/compose.prod.yaml" ]]; then
    active="$(readlink -f "$root/current")"
  fi
  if [[ "$skip_backup" == false ]]; then
    echo "==> 2/5 Taking pre-deploy encrypted snapshot on VPS..."
    "${compose[@]}" -f "$active/compose.prod.yaml" exec -T worker node --conditions=react-server --import tsx scripts/backup.ts </dev/null
  else
    echo "==> 2/5 Skipping pre-deploy backup (--skip-backup)."
  fi

  echo "==> 3/5 Building images from the staged release..."
  compose+=(-f "$release/compose.prod.yaml")
  "${compose[@]}" build "${build_services[@]}" </dev/null

  echo "==> 4/5 Running database migrations and waiting for services..."
  "${compose[@]}" run -T --rm migrate </dev/null
  if ! "${compose[@]}" up -d --no-build --remove-orphans --wait --wait-timeout 120 "${up_services[@]}" </dev/null; then
    "${compose[@]}" ps -a </dev/null || true
    exit 1
  fi
  ln -s "$release" "$release/.active-release"
  mv -Tf "$release/.active-release" "$root/current"

  echo "==> 5/5 Verifying health..."
  "${compose[@]}" exec -T worker node --conditions=react-server --import tsx scripts/check-operations.ts </dev/null
}
deploy_remote "$@"
REMOTE
  local health_code
  if ! health_code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 https://app.may-be.gay/api/health)" || [[ "$health_code" != 200 ]]; then
    echo "Error: public health check failed (HTTP ${health_code:-unavailable})." >&2
    return 1
  fi
  echo "==> https://app.may-be.gay/api/health -> HTTP ${health_code}"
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
  export -f deploy_with_ip
  export REF COMMIT_SHA SSH_KEY SSH_USER REMOTE_DIR SKIP_BACKUP WITH_CADDY
  export BUILD_SERVICES_STR="${BUILD_SERVICES[*]}"
  export UP_SERVICES_STR="${UP_SERVICES[*]}"
  exec "$BWS_AGENT" run --secret "$SECRET_ID" MBG_SERVER_IP -- bash -c '
    set -euo pipefail
    read -ra BUILD_SERVICES <<< "$BUILD_SERVICES_STR"
    read -ra UP_SERVICES <<< "$UP_SERVICES_STR"
    deploy_with_ip
  '
fi
