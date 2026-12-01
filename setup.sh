#!/usr/bin/env bash
# One-command local setup for ComplyOS.
#
#   ./setup.sh            start ComplyOS at http://localhost:3000 (first run creates secrets and an admin)
#   ./setup.sh present    start the guided presentation (Northstar Finance, no sign-in) at /audits
#   ./setup.sh demo       same as present
#   ./setup.sh stop       stop everything (data is kept)
#   ./setup.sh status     show what is running
#   ./setup.sh reset      stop and DELETE all local data, then start fresh
#
# Needs: Docker with Compose v2, openssl, curl. Works on Linux, macOS and Windows (WSL).
set -euo pipefail
cd "$(dirname "$0")"
mode=${1:-start}
url=http://localhost:3000
say() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf '\033[31mError:\033[0m %s\n' "$*" >&2; exit 1; }

need() { command -v "$1" >/dev/null 2>&1 || die "$1 is not installed. $2"; }
need docker "Install Docker Desktop (macOS/Windows) or Docker Engine (Linux): https://docs.docker.com/get-docker/"
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is missing. Update Docker Desktop or install the compose plugin."
docker info >/dev/null 2>&1 || die "Docker is installed but not running. Start Docker Desktop (or the docker service) and try again."
need openssl "Install OpenSSL (it ships with macOS and most Linux distributions)."
need curl "Install curl."

case "$mode" in
  stop) docker compose down; say "Stopped. Your data is kept; run ./setup.sh to start again."; exit 0 ;;
  status) docker compose ps; exit 0 ;;
  reset)
    read -r -p "This deletes ALL local ComplyOS data (database, evidence, admin account). Type 'reset' to continue: " answer
    [ "$answer" = reset ] || die "Cancelled."
    docker compose down --volumes --remove-orphans
    rm -f .env .complyos-admin
    mode=start ;;
  present) mode=demo ;;
  start|demo) ;;
  *) sed -n '2,11p' "$0"; exit 1 ;;
esac

# 1. Secrets, created once and kept in .env (never committed).
if [ ! -f .env ]; then
  say "Creating local secrets in .env"
  (umask 077
   for key in POSTGRES_PASSWORD APP_DB_PASSWORD WORKER_DB_PASSWORD OPERATOR_PASSWORD RELAY_TOKEN; do
     echo "$key=$(openssl rand -hex 32)"
   done
   echo "AUTH_MODE=named"
   echo "PUBLIC_URL=$url") > .env
fi
# Encrypts credentials stored for direct connections. Added to existing installs too; keep it with the database backup.
if ! grep -q '^COMPLYOS_SECRET_KEY=.' .env; then
  (umask 077; echo "COMPLYOS_SECRET_KEY=$(openssl rand -hex 32)" >> .env)
fi
# A self-hosted server runs inside the customer's network, so it may reach internal databases.
grep -q '^COMPLYOS_PRIVATE_NETWORK=' .env || echo "COMPLYOS_PRIVATE_NETWORK=1" >> .env
# The demo flag is per run, not stored.
if [ "$mode" = demo ]; then export COMPLYOS_MOCK_DEMO=1; else export COMPLYOS_MOCK_DEMO=0; fi

# 2. Build and start, waiting until every service is healthy.
say "Building and starting ComplyOS (the first run takes a few minutes)…"
port_owner=$(docker compose ps -q app 2>/dev/null || true)
if [ -z "$port_owner" ] && (curl -s -o /dev/null --max-time 2 "$url" 2>/dev/null); then
  die "Something else is already using port 3000. Stop it and run ./setup.sh again."
fi
if ! { docker compose up -d --build && docker compose up -d --wait --wait-timeout 300 app; }; then
  docker compose logs --tail 40 migrate app db >&2 || true
  die "ComplyOS did not start. The last log lines are above."
fi
curl -fsS --retry 10 --retry-delay 2 --retry-all-errors "$url/api/health" >/dev/null || die "ComplyOS started but $url/api/health does not answer."

# 3. First administrator, created once. The password is shown only now.
if [ "$mode" = demo ]; then
  say ""
  say "Ready to present: $url/audits"
  echo "Follow the six steps on screen. Presenter script: docs/demo-script.md. Stop with ./setup.sh stop"
  exit 0
fi
if [ ! -f .complyos-admin ]; then
  password=$(docker compose run --rm -T migrate node scripts/identity.mjs issue operator admin admin 2>/dev/null | tail -1)
  [ -n "$password" ] || die "Could not create the administrator. Run: docker compose logs migrate"
  date -u +%FT%TZ > .complyos-admin
  say ""
  say "ComplyOS is running: $url"
  echo "  User name: admin"
  echo "  Password:  $password"
  echo "  Save this password now; it is not shown again. Invite others in Settings."
else
  say ""
  say "ComplyOS is running: $url"
  echo "  Sign in with your existing accounts. Lost the admin password? Run ./setup.sh reset (deletes local data)."
fi
echo "Next: Settings → Connect a system, then Audit. Stop with ./setup.sh stop"
