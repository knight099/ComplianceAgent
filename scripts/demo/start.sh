#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
if [[ -z ${PG_BIN:-} ]]; then PG_BIN=$(pg_config --bindir); fi
[[ -x "$PG_BIN/initdb" && -x "$PG_BIN/pg_ctl" ]] || { echo "Set PG_BIN to the PostgreSQL server binaries." >&2; exit 1; }
[[ -f .next/BUILD_ID ]] || { echo "Run npm ci and npm run build first." >&2; exit 1; }
port=${DEMO_PORT:-3100}
[[ $port =~ ^[1-9][0-9]{0,4}$ ]] && ((port<=65535)) || { echo "Invalid DEMO_PORT." >&2; exit 1; }
dir=$(mktemp -d /tmp/complyos-demo.XXXXXXXX)
app_pid=
cleanup() {
  if [[ -n $app_pid ]]; then kill "$app_pid" 2>/dev/null || true; wait "$app_pid" 2>/dev/null || true; fi
  if [[ -f "$dir/db/postmaster.pid" ]]; then "$PG_BIN/pg_ctl" -D "$dir/db" stop -m fast >/dev/null; fi
  rm -rf -- "$dir"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
"$PG_BIN/initdb" -D "$dir/db" -U demo_admin -A trust --locale=C >"$dir/init.log"
"$PG_BIN/pg_ctl" -D "$dir/db" -o "-k $dir -p 55493 -c listen_addresses=''" -l "$dir/postgres.log" start >/dev/null
socket="?host=$dir&port=55493"
export DATABASE_URL="postgresql://demo_admin@localhost/postgres$socket"
export APP_DB_PASSWORD="$(openssl rand -hex 24)" WORKER_DB_PASSWORD="$(openssl rand -hex 24)"
export COMPLYOS_LOCAL_DEMO=1
export AUTH_MODE=named CONTROL_URL="http://127.0.0.1:$port" EXECUTOR_SOURCE=payroll
export REMEDIATION_APPROVERS='{"installation":["approver"]}' REMEDIATION_EXECUTORS='{"installation":["payroll-executor"]}'
export ALERT_WEBHOOK_URL='' SAVIYNT_CONFIG='' OPA_ORIGIN='' RELAY_SPOOL_DIR="$dir/spool"
node scripts/migrate.mjs --provision-runtime
node scripts/demo/seed.mjs "$dir"
export DATABASE_URL="postgresql://complyos_app:$APP_DB_PASSWORD@localhost/postgres$socket"
export SOURCE_DATABASE_URL="postgresql://payroll_collector@localhost/payroll$socket"
export EXECUTOR_DATABASE_URL="postgresql://payroll_executor@localhost/payroll$socket"
export RELAY_TOKEN="$(cat "$dir/collector")" EXECUTOR_TOKEN="$(cat "$dir/executor")"
node node_modules/next/dist/bin/next start -p "$port" -H 127.0.0.1 >"$dir/app.log" 2>&1 &
app_pid=$!
# A matching named login also verifies this server is using the new database.
for ((n=0;n<60;n++)); do
  kill -0 "$app_pid" 2>/dev/null || { cat "$dir/app.log" >&2; exit 1; }
  if curl -fsS --max-time 2 -u "investigator:$(cat "$dir/investigator")" "$CONTROL_URL/api/v1/access-reviews" >/dev/null 2>&1; then break; fi
  sleep 1
done
((n<60)) || { echo "Local app did not become ready." >&2; exit 1; }
node relay/run.mjs "$dir/scope.json"
node relay/access-report.mjs "$dir/policy.json" "$dir/scope.json" >"$dir/review.json"
curl -fsS -H "Authorization: Bearer $RELAY_TOKEN" -H 'Content-Type: application/json' --data-binary "@$dir/review.json" "$CONTROL_URL/api/v1/access-reviews" >/dev/null
echo "Organization audit: $CONTROL_URL/demo · Remediation: $CONTROL_URL/operations"
echo "Passwords: $dir/investigator and $dir/approver (use separate browser profiles)."
echo "Ctrl-C stops the app and removes this rehearsal's database and credentials."
while kill -0 "$app_pid" 2>/dev/null; do
  node relay/execute-grant.mjs
  verification=$(node relay/access-report.mjs --verify-next "$dir/policy.json" "$dir/scope.json")
  if [[ -n $verification ]]; then
    echo "$verification"
    node relay/run.mjs "$dir/scope.json"
  fi
  sleep 4
done
exit 1
