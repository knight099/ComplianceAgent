#!/usr/bin/env bash
# Hosted lifecycle check: edge, two isolated customers, backup, restore, upgrade, removal.
set -euo pipefail
export HOSTED_ROOT=$(mktemp -d) BASE_DOMAIN=localhost TLS_ISSUER=internal
export BACKUP_PASSPHRASE_FILE="$HOSTED_ROOT/backup.key"; openssl rand -hex 32 > "$BACKUP_PASSPHRASE_FILE"
t=scripts/hosted/tenant.sh
cleanup() {
  for c in acme globex; do [ -d "$HOSTED_ROOT/tenants/$c" ] && $t remove $c --confirm $c >/dev/null 2>&1 || true; done
  HOSTED_ROOT=$HOSTED_ROOT docker compose -p complyos-edge -f deploy/hosted/compose.edge.yaml down --volumes >/dev/null 2>&1 || true
}
trap cleanup EXIT
[ "${SKIP_BUILD:-}" = 1 ] || $t build
$t edge
$t create acme alice > "$HOSTED_ROOT/acme.out"; $t create globex bob > "$HOSTED_ROOT/globex.out"
A=$(sed -n 's/^Password (shown once): //p' "$HOSTED_ROOT/acme.out"); G=$(sed -n 's/^Password (shown once): //p' "$HOSTED_ROOT/globex.out")
get() { curl -sk --resolve "$1.localhost:443:127.0.0.1" "${@:3}" "https://$1.localhost$2"; }
code() { get "$1" "$2" -o /dev/null -w '%{http_code}' "${@:3}"; }
get acme /api/health | jq -e '.database == "ok"'; get globex /api/health | jq -e '.database == "ok"'
test "$(code acme /api/v1/admin -u "alice:$A")" = 200
test "$(code globex /api/v1/admin -u "alice:$A")" = 401
test "$(code globex /api/v1/admin -u "bob:$G")" = 200
# Data written to acme is not visible in globex, survives backup and restore.
get acme /api/v1/admin -u "alice:$A" -H 'Content-Type: application/json' -d '{"op":"invite","name":"carol","role":"reviewer"}' | jq -e '.password'
get globex /api/v1/admin -u "bob:$G" | jq -e '[.identities[].name] == ["bob"]'
backup=$($t backup acme | tail -1)
get acme /api/v1/admin -u "alice:$A" -H 'Content-Type: application/json' -d '{"op":"invite","name":"dave","role":"reviewer"}' | jq -e '.password'
$t restore acme "$backup" >/dev/null
for i in $(seq 1 30); do [ "$(code acme /api/health)" = 200 ] && break; sleep 2; done
get acme /api/v1/admin -u "alice:$A" | jq -e '[.identities[].name] | (index("carol") != null) and (index("dave") == null)'
$t list | grep -E '^(acme|globex) +ok +ok'
$t upgrade --all | grep -c '"status":"ok"' | grep -x 2 >/dev/null
! $t remove globex 2>/dev/null
$t remove globex --confirm globex >/dev/null
test "$(code globex /api/health)" != 200
get acme /api/health | jq -e '.status == "ok"'
test -z "$(docker volume ls -q --filter name=complyos-globex)"
echo "Hosted lifecycle verified"
