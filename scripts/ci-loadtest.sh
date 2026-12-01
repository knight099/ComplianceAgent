#!/usr/bin/env bash
# Smoke run of the k6 load test against a local stack: PostgreSQL, migrations, the built app in
# named sign-in mode, a test operator and an unbound relay credential. Fails if a threshold fails.
# Needs Docker and a built app (npm run build). Usage: scripts/ci-loadtest.sh [duration]
set -euo pipefail
cd "$(dirname "$0")/.."
duration=${1:-30s}
name=complyos-loadtest-db
port=${LOADTEST_DB_PORT:-55499}
app_port=${LOADTEST_APP_PORT:-3399}
cleanup() { [ -n "${app:-}" ] && kill "$app" 2>/dev/null || true; docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" -e POSTGRES_PASSWORD=loadtest -p "$port:5432" postgres:17-alpine >/dev/null
for _ in $(seq 60); do docker exec "$name" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
sleep 2
export DATABASE_URL="postgres://postgres:loadtest@127.0.0.1:$port/postgres" AUTH_MODE=named RATE_LIMIT_DISABLED=1
node scripts/migrate.mjs
node scripts/identity.mjs create-organization installation
operator_password=$(node scripts/identity.mjs issue operator loadtest analyst)
relay_token=$(node scripts/identity.mjs issue relay loadtest-relay loadtest:0)
node node_modules/next/dist/bin/next start -p "$app_port" > /tmp/complyos-loadtest-app.log 2>&1 &
app=$!
for _ in $(seq 60); do curl -fs "http://127.0.0.1:$app_port/api/health" >/dev/null 2>&1 && break; sleep 1; done
docker run --rm -i --network host -v "$PWD/loadtest:/scripts:ro" grafana/k6:0.57.0 run --quiet \
  -e BASE_URL="http://127.0.0.1:$app_port" -e OPERATOR=loadtest -e OPERATOR_PASSWORD="$operator_password" \
  -e RELAY_TOKEN="$relay_token" -e RELAY_SOURCE=loadtest:0 -e PROFILE=smoke -e DURATION="$duration" /scripts/complyos.js
