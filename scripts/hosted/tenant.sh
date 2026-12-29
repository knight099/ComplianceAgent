#!/usr/bin/env bash
# Hosted ComplyOS: one isolated stack per customer (own database, volumes and secrets)
# behind a shared HTTPS edge. Run from the repository checkout on the hosting server.
#
#   HOSTED_ROOT=/srv/complyos BASE_DOMAIN=complyos.example.com scripts/hosted/tenant.sh <command>
#
#   edge                      start or update the shared HTTPS proxy
#   build                     build the application image (complyos-app:<git commit>, tagged latest)
#   create <customer> [admin] create a customer stack and its first administrator
#   list                      customers with health and version
#   upgrade <customer>|--all  back up, then roll the customer(s) to the current image
#   backup <customer>         encrypted backup (needs BACKUP_PASSPHRASE_FILE)
#   restore <customer> <file> restore a backup into the customer's stack
#   remove <customer> --confirm <customer>   back up, then delete the customer and its data
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
root=${HOSTED_ROOT:?set HOSTED_ROOT, for example /srv/complyos}
domain=${BASE_DOMAIN:?set BASE_DOMAIN, for example complyos.example.com}
image=${COMPLYOS_IMAGE:-complyos-app:latest}
umask 077
mkdir -p "$root/tenants" "$root/sites" "$root/backups" "$root/removed"

die() { echo "error: $*" >&2; exit 1; }
valid() { [[ "$1" =~ ^[a-z][a-z0-9-]{1,30}$ ]] || die "customer names use lowercase letters, digits and dashes (2-31 characters)"; }
tc() { # docker compose for one customer
  local t=$1; shift
  # Each customer has its own integrations folder (SIEM and ticketing settings and secrets).
  if [ -f "$root/tenants/$t/.env" ] && ! grep -q '^INTEGRATIONS_DIR=' "$root/tenants/$t/.env"; then
    install -d -m 755 "$root/tenants/$t/integrations"
    echo "INTEGRATIONS_DIR=$root/tenants/$t/integrations" >> "$root/tenants/$t/.env"
  fi
  docker compose --project-directory "$repo" --env-file "$root/tenants/$t/.env" -p "complyos-$t" \
    -f "$repo/compose.yaml" -f "$repo/deploy/hosted/tenant.override.yaml" "$@"
}
edge() { HOSTED_ROOT="$root" docker compose --project-directory "$repo/deploy/hosted" -p complyos-edge -f "$repo/deploy/hosted/compose.edge.yaml" "$@"; }
reload_edge() { edge exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null; }
health() { edge exec -T caddy wget -qO- "http://app-$1:3000/api/health" 2>/dev/null || echo '{"status":"unreachable"}'; }

cmd=${1:-}; shift || true
case "$cmd" in
  edge)
    docker network inspect complyos-edge >/dev/null 2>&1 || docker network create complyos-edge >/dev/null
    edge up -d --wait
    echo "Edge running. Point *.$domain (or each customer name) at this server."
    ;;
  build)
    tag=$(git -C "$repo" rev-parse --short HEAD 2>/dev/null || date +%Y%m%d%H%M)
    docker build -t "complyos-app:$tag" -t complyos-app:latest "$repo"
    echo "Built complyos-app:$tag"
    ;;
  create)
    t=${1:-}; admin=${2:-admin}; valid "$t"
    [[ "$admin" =~ ^[A-Za-z0-9_.-]{1,80}$ ]] || die "invalid administrator name"
    [ ! -e "$root/tenants/$t" ] || die "customer $t already exists"
    docker image inspect "$image" >/dev/null 2>&1 || die "image $image not found; run: $0 build"
    mkdir -p "$root/tenants/$t"
    {
      for key in POSTGRES_PASSWORD APP_DB_PASSWORD WORKER_DB_PASSWORD RELAY_TOKEN COMPLYOS_SECRET_KEY; do echo "$key=$(openssl rand -hex 32)"; done
      echo "OPERATOR_PASSWORD="
      echo "COMPLYOS_PRIVATE_NETWORK=0"
      echo "AUTH_MODE=named"
      echo "TENANT=$t"
      echo "PUBLIC_URL=https://$t.$domain"
      echo "COMPLYOS_IMAGE=$image"
      echo "COMPLYOS_RELAY_IMAGE=${COMPLYOS_RELAY_IMAGE:-}"
    } > "$root/tenants/$t/.env"
    tc "$t" up -d --no-build --wait --wait-timeout 240
    password=$(tc "$t" run --rm -T migrate node scripts/identity.mjs issue operator "$admin" admin | tail -1)
    cat > "$root/sites/$t.caddy" <<SITE
$t.$domain {
	tls {
		issuer {\$TLS_ISSUER:acme}
	}
	encode gzip
	request_body {
		max_size 16MB
	}
	reverse_proxy app-$t:3000 {
		header_up X-Request-Id {http.request.uuid}
	}
	log {
		output stdout
		format json
	}
}
SITE
    reload_edge
    date -u +%FT%TZ > "$root/tenants/$t/created"
    echo "Customer $t is ready at https://$t.$domain"
    echo "First administrator: $admin"
    echo "Password (shown once): $password"
    ;;
  list)
    printf '%-24s %-12s %-10s %s\n' CUSTOMER HEALTH DATABASE ADDRESS
    for dir in "$root"/tenants/*/; do
      [ -d "$dir" ] || continue
      t=$(basename "$dir")
      h=$(health "$t")
      printf '%-24s %-12s %-10s %s\n' "$t" "$(echo "$h" | sed -n 's/.*"status":"\([a-z]*\)".*/\1/p')" \
        "$(echo "$h" | sed -n 's/.*"database":"\([a-z-]*\)".*/\1/p')" "https://$t.$domain"
    done
    ;;
  backup)
    t=${1:-}; valid "$t"; [ -d "$root/tenants/$t" ] || die "no customer $t"
    COMPOSE_PROJECT_NAME="complyos-$t" COMPOSE_FILE="$repo/compose.yaml:$repo/deploy/hosted/tenant.override.yaml" \
      COMPOSE_ENV_FILES="$root/tenants/$t/.env" "$repo/scripts/backup.sh" "$root/backups/$t"
    ;;
  restore)
    t=${1:-}; file=${2:-}; valid "$t"; [ -d "$root/tenants/$t" ] || die "no customer $t"; [ -f "$file" ] || die "backup file not found"
    COMPOSE_PROJECT_NAME="complyos-$t" COMPOSE_FILE="$repo/compose.yaml:$repo/deploy/hosted/tenant.override.yaml" \
      COMPOSE_ENV_FILES="$root/tenants/$t/.env" "$repo/scripts/restore.sh" "$file"
    ;;
  upgrade)
    target=${1:-}; [ -n "$target" ] || die "give a customer name or --all"
    if [ "$target" = --all ]; then mapfile -t list < <(ls "$root/tenants"); else valid "$target"; list=("$target"); fi
    for t in "${list[@]}"; do
      [ -d "$root/tenants/$t" ] || die "no customer $t"
      if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ]; then "$0" backup "$t" >/dev/null; else echo "warning: BACKUP_PASSPHRASE_FILE not set, upgrading $t without a backup" >&2; fi
      sed -i "s|^COMPLYOS_IMAGE=.*|COMPLYOS_IMAGE=$image|" "$root/tenants/$t/.env"
      tc "$t" up -d --no-build --wait --wait-timeout 240
      echo "$t: $(health "$t")"
    done
    ;;
  remove)
    t=${1:-}; valid "$t"
    [ "${2:-}" = --confirm ] && [ "${3:-}" = "$t" ] || die "to delete $t and all its data, run: $0 remove $t --confirm $t"
    [ -d "$root/tenants/$t" ] || die "no customer $t"
    if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ]; then "$0" backup "$t"; else die "set BACKUP_PASSPHRASE_FILE so a final backup is taken first"; fi
    rm -f "$root/sites/$t.caddy"; reload_edge
    tc "$t" down --volumes --remove-orphans
    mv "$root/tenants/$t" "$root/removed/$t-$(date -u +%Y%m%dT%H%M%SZ)"
    echo "Customer $t removed. Its final backup is in $root/backups/$t"
    ;;
  *) sed -n '2,15p' "$0"; exit 1 ;;
esac
