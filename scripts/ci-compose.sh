#!/usr/bin/env bash
set -euo pipefail

# Unique disposable volumes keep the restart test independent of local installations.
export COMPOSE_PROJECT_NAME="pilot-ci-$(openssl rand -hex 6)"
for variable in POSTGRES_PASSWORD APP_DB_PASSWORD WORKER_DB_PASSWORD OPERATOR_PASSWORD RELAY_TOKEN; do
  printf -v "$variable" '%s' "$(openssl rand -hex 32)"
  export "$variable"
done
export AUTH_MODE=shared ALERT_WEBHOOK_URL='' COMPLYOS_MONITOR_ORGANIZATION=installation
trap 'docker compose down --volumes --remove-orphans' EXIT

start() {
  docker compose up -d --wait --wait-timeout 180
  test "$(docker inspect --format '{{.State.ExitCode}}' "$(docker compose ps -aq migrate)")" = 0
}
base=http://127.0.0.1:3000
read_api() {
  curl --retry 12 --retry-delay 2 --retry-all-errors -fsS -u "operator:$OPERATOR_PASSWORD" "$base$1"
}
docker compose build
start
read_api /api/v1/assessments | jq -e 'length == 0'
curl -fsS "$base/api/health" | jq -e '.status == "ok" and .database == "ok"'
test "$(docker compose exec -T app id -u)" != 0
id=$(cat /proc/sys/kernel/random/uuid)
body=$(jq -nc --arg id "$id" --arg now "$(date -u +%FT%TZ)" \
  '{id:$id,source:"ci-source",observed:$now,policy:"hr.postgres.offboarding/v1",results:[{employeeId:"ci-employee",role:"ci-role",resource:"ci-table",decision:"RETAINED",evidence:{}}]}')
curl -fsS -H "Authorization: Bearer $RELAY_TOKEN" -H 'Content-Type: application/json' \
  -d "$body" "$base/api/assessments" | jq -e --arg id "$id" '.id == $id'
# AI audit trail: a rules-mode plan is recorded, an unknown incident is refused.
curl -fsS -u "operator:$OPERATOR_PASSWORD" -H 'Content-Type: application/json' \
  -d '{"docs":[{"name":"sop.md","text":"Remove payroll database access when staff leave."}]}' \
  "$base/api/v1/audit-plans" | jq -e '.mode == "rules" and (.checks | length) == 1'
read_api /api/v1/ai-activity | jq -e 'any(.[]; .operation == "plan" and .mode == "rules")'
test "$(curl -s -o /dev/null -w '%{http_code}' -u "operator:$OPERATOR_PASSWORD" -H 'Content-Type: application/json' \
  -d "{\"review\":\"$(printf 'a%.0s' {1..64})\",\"employee\":\"x\",\"resource\":[\"a\",\"b\"]}" \
  "$base/api/v1/access-incidents/investigate")" = 404
# Leaver access: a relay uploads a GitHub report and operators see it.
leaver=$(jq -nc --arg now "$(date -u +%FT%TZ)" '{format:"complyos.leaver-access/v1",system:"github",source:"github:ci-org",observedAt:$now,coverage:{members:true},errors:[],results:[{employeeId:"ci-leaver",account:"ci-login",decision:"ACCESS_RETAINED",paths:["Organization member"]}]}')
curl -fsS -H "Authorization: Bearer $RELAY_TOKEN" -H 'Content-Type: application/json' -d "$leaver" "$base/api/v1/leaver-access" | jq -e '.id | length == 64'
read_api /api/v1/leaver-access | jq -e 'any(.[]; .system == "github" and .report.results[0].decision == "ACCESS_RETAINED")'
# Laptop data discovery: enroll, scan a sample folder, upload the signed bundle, read it back.
docker compose exec -T app node scripts/evidence.mjs enroll CI-LAPTOP installation
scan_dir=$(mktemp -d)
mkdir -p "$scan_dir/Work"
printf 'name,email\nA,ci.person@example.com\n' > "$scan_dir/Work/people.csv"
docker compose exec -T app cat /app/.data/CI-LAPTOP.json |
  jq --arg root "$scan_dir/Work" '. + {content_scan:{roots:[$root]}}' > "$scan_dir/device.json"
python3 collectors/content_scan.py "$scan_dir/device.json" "$scan_dir/bundle.json"
curl -fsS -H 'Content-Type: application/json' --data-binary "@$scan_dir/bundle.json" "$base/api/device" | jq -e '.id | length == 64'
read_api /api/v1/device-scans | jq -e 'any(.[]; .device == "CI-LAPTOP" and .totals["email address"] == 1)'
! read_api /api/v1/device-scans | grep 'ci.person@example.com' >/dev/null
rm -rf "$scan_dir"
# Data classification: a relay uploads a table classification; values are refused.
cls=$(jq -nc --arg now "$(date -u +%FT%TZ)" '{format:"complyos.data-classification/v1",system:"postgres",source:"ci-source",observedAt:$now,coverage:{complete:true},errors:[],entries:[{kind:"table",location:"public.customers",level:"restricted",categories:["pan"],columns:[{name:"pan_no",categories:[{category:"pan",by:"name"}]}]}]}')
curl -fsS -H "Authorization: Bearer $RELAY_TOKEN" -H 'Content-Type: application/json' -d "$cls" "$base/api/v1/classifications" | jq -e '.id | length == 64'
test "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $RELAY_TOKEN" -H 'Content-Type: application/json' -d "$(echo "$cls" | jq -c '.entries[0].samples=["ABCPE1234F"]')" "$base/api/v1/classifications")" = 400
read_api /api/v1/classifications | jq -e 'any(.[]; .source == "ci-source" and .unreviewedSensitive == ["public.customers"])'
docker compose exec -T collection-monitor node scripts/collection-monitor.mjs --once
read_api /api/collection-alerts | jq -e '.checked_at != null'
# SIEM delivery works with the monitor's own database login (vault events reach a stub Splunk).
docker compose exec -T collection-monitor node --input-type=module -e '
import { runIntegrations } from "./lib/integration-sync.mjs";
const seen = [];
const fetchImpl = async (url, o) => { seen.push(...o.body.split("\n").map((l) => JSON.parse(l).event)); return new Response("{\"code\":0}"); };
const [r] = await runIntegrations("installation", [{ id: "ci-splunk", type: "splunk", url: "https://splunk.invalid", token: "t", sourcetype: "complyos:event", history: true }], { fetchImpl });
if (r.error || !r.sent || !seen.some((e) => e.category === "evidence")) { console.error(JSON.stringify(r)); process.exit(1); }
const [again] = await runIntegrations("installation", [{ id: "ci-splunk", type: "splunk", url: "https://splunk.invalid", token: "t", sourcetype: "complyos:event", history: true }], { fetchImpl });
if (again.sent !== 0) process.exit(1);
console.log("integrations: delivered", r.sent, "events");
process.exit(0);'
test "$(docker compose exec -T db psql -U complyos -tAc "SELECT sent>0 AND consecutive_failures=0 FROM integration_status WHERE integration='ci-splunk'")" = t
docker compose down
start
read_api /api/v1/assessments | jq -e --arg id "$id" 'any(.[]; .id == $id and .source == "ci-source")'
read_api /api/collection-health | jq -e 'any(.[]; .source == "ci-source" and .freshness == "Current" and .evaluated == 1 and .retained == 1 and .no_scoped_grant == 0 and .unknown == 0)'
