#!/usr/bin/env bash
# End-to-end check of leaver access removal with individual sign-in:
# report -> request (alice) -> self-approval refused -> approval (bob) -> executor lease and
# receipt -> independent re-check verifies -> People view shows the verified removal.
set -euo pipefail
export COMPOSE_PROJECT_NAME="removals-ci-$(openssl rand -hex 6)"
for variable in POSTGRES_PASSWORD APP_DB_PASSWORD WORKER_DB_PASSWORD OPERATOR_PASSWORD RELAY_TOKEN; do
  printf -v "$variable" '%s' "$(openssl rand -hex 32)"; export "$variable"
done
export AUTH_MODE=named ALERT_WEBHOOK_URL='' COMPLYOS_MONITOR_ORGANIZATION=installation
export REMEDIATION_APPROVERS='{"installation":["alice","bob"]}' REMEDIATION_EXECUTORS='{"installation":["gh-exec"]}'
trap 'docker compose down --volumes --remove-orphans' EXIT
docker compose up -d --wait --wait-timeout 180
base=http://127.0.0.1:3000
issue() { docker compose run --rm -T migrate node scripts/identity.mjs issue "$@" | tail -1; }
alice=$(issue operator alice admin); bob=$(issue operator bob)
reader=$(issue relay gh-reader github:ci-org); executor=$(issue relay gh-exec github:ci-org)
as() { local user=$1 key=$2; shift 2; curl -sS -u "$user:$key" "$@"; }
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
report() {
  jq -nc --arg d "$1" --arg now "$(date -u +%FT%T.%3NZ)" '{format:"complyos.leaver-access/v1",system:"github",source:"github:ci-org",observedAt:$now,coverage:{members:true},errors:[],
    results:[{employeeId:"E104",account:"jordan-lee",decision:$d} + (if $d=="ACCESS_RETAINED" then {paths:["Organization member"]} else {} end)]}'
}
upload() { curl -fsS -H "Authorization: Bearer $reader" -H 'Content-Type: application/json' -d "$(report "$1")" "$base/api/v1/leaver-access"; }

upload ACCESS_RETAINED | jq -e '.id'
as alice "$alice" "$base/api/v1/leavers" | jq -e '.[0].employeeId == "E104" and .[0].status == "access open" and .[0].systems[0].canPropose'
id=$(as alice "$alice" -H 'Content-Type: application/json' -d '{"op":"propose","employee":"E104","system":"github","source":"github:ci-org","reason":"left"}' "$base/api/v1/access-removals" | jq -r .id)
test "$(status -u "alice:$alice" -H 'Content-Type: application/json' -d "{\"op\":\"approve\",\"id\":\"$id\"}" "$base/api/v1/access-removals")" = 403
test "$(status -H "Authorization: Bearer $executor" "$base/api/v1/access-removals/queue")" = 204
test "$(status -H "Authorization: Bearer $reader" "$base/api/v1/access-removals/queue")" = 403
as bob "$bob" -H 'Content-Type: application/json' -d "{\"op\":\"approve\",\"id\":\"$id\"}" "$base/api/v1/access-removals" | jq -e '.state == "approved"'
curl -fsS -H "Authorization: Bearer $executor" "$base/api/v1/access-removals/queue" | jq -e --arg id "$id" '.id == $id and .action == "github.remove_member" and .account == "jordan-lee"'
curl -fsS -H "Authorization: Bearer $executor" -H 'Content-Type: application/json' \
  -d "{\"id\":\"$id\",\"outcome\":\"executed\",\"detail\":\"removed organization membership\"}" "$base/api/v1/access-removals/queue" | jq -e '.state == "executed"'
test "$(status -H "Authorization: Bearer $executor" -H 'Content-Type: application/json' -d "$(report NO_ACCESS)" "$base/api/v1/leaver-access")" = 403
sleep 1
upload NO_ACCESS | jq -e '.verified == 1'
as alice "$alice" "$base/api/v1/leavers" | jq -e '.[0].status == "clear" and .[0].systems[0].removal.state == "verified" and .[0].systems[0].removal.approver == "bob"'
test "$(status -u "alice:$alice" "$base/leavers")" = 200
# Microsoft 365: a public file with personal data is fixed through the same two-person flow.
m365_reader=$(issue relay m365-reader m365:contoso)
sharing() {
  jq -nc --argjson findings "$1" --arg now "$(date -u +%FT%T.%3NZ)" '{format:"complyos.sharing-review/v1",system:"m365",source:"m365:contoso",observedAt:$now,
    coverage:{complete:true},errors:[],stats:{files:3},summary:{public:($findings|length),withPersonalData:($findings|length),notInspected:0},findings:$findings}'
}
file='[{"driveId":"d1","itemId":"f1","name":"Benefits.docx","webUrl":"https://contoso.sharepoint.com/f1","site":"HR","library":"Documents","links":[{"id":"p1","scope":"anonymous","type":"edit"}],"categories":{"email":2},"decision":"PUBLIC_WITH_PERSONAL_DATA"}]'
curl -fsS -H "Authorization: Bearer $m365_reader" -H 'Content-Type: application/json' -d "$(sharing "$file")" "$base/api/v1/sharing-reviews" | jq -e '.id'
as alice "$alice" "$base/api/v1/sharing-reviews" | jq -e '.[0].summary.withPersonalData == 1 and .[0].findings[0].fix == null'
fix=$(as alice "$alice" -H 'Content-Type: application/json' -d '{"op":"propose_sharing","source":"m365:contoso","driveId":"d1","itemId":"f1"}' "$base/api/v1/access-removals" | jq -r .id)
as bob "$bob" -H 'Content-Type: application/json' -d "{\"op\":\"approve\",\"id\":\"$fix\"}" "$base/api/v1/access-removals" | jq -e '.state == "approved"'
echo "Microsoft 365 fix approved; executor for m365 is a separate identity and is exercised in the integration test"
# Access history through the app's restricted database login: E104's GitHub access over time.
as alice "$alice" "$base/api/v1/access-history?employee=E104&timeline=1" | jq -e 'any(.intervals[]; .system == "github" and .state == "access") and any(.events[]; .kind == "removal verified")'
as alice "$alice" "$base/api/v1/access-history" | jq -e 'any(.sources[]; .source == "github:ci-org")'
# Audit workflow: build a plan from a policy, approve it, and read the step status.
docs='[{"name":"exit.md","text":"Disable GitHub accounts of leavers within 24 hours.\nFiles with personal data must never be shared through a public link."}]'
plan=$(as alice "$alice" -H 'Content-Type: application/json' -d "{\"docs\":$docs}" "$base/api/v1/audit-plans")
as alice "$alice" -H 'Content-Type: application/json' -d "{\"op\":\"approve_plan\",\"plan\":$plan,\"docs\":$docs}" "$base/api/v1/audit" | jq -e '.id'
forged=$(echo "$plan" | jq -c '.checks[0].citations[0].quote = "forged"')
test "$(status -u "alice:$alice" -H 'Content-Type: application/json' -d "{\"op\":\"approve_plan\",\"plan\":$forged,\"docs\":$docs}" "$base/api/v1/audit")" = 400
as alice "$alice" "$base/api/v1/audit" | jq -e '.plan.approvedBy == "alice" and (.plan.checks | length) == 2 and .steps.plan == "done" and (.evidence | map(.id) | index("files")) != null'
test "$(status -u "alice:$alice" "$base/audit")" = 200

# Self-service administration through the app's restricted database login.
test "$(status -u "bob:$bob" "$base/api/v1/admin")" = 403
invited=$(as alice "$alice" -H 'Content-Type: application/json' -d '{"op":"invite","name":"carol","role":"reviewer","canApprove":true}' "$base/api/v1/admin")
carol=$(echo "$invited" | jq -r .password); request=$(echo "$invited" | jq -r .pendingRequest)
# One admin alone cannot create an approver: the right waits for a second administrator.
as carol "$carol" "$base/api/v1/access-removals" | jq -e '.can_approve == false'
test "$(status -u "alice:$alice" -H 'Content-Type: application/json' -d "{\"op\":\"decide_privilege\",\"id\":\"$request\",\"decision\":\"confirm\"}" "$base/api/v1/admin")" = 403
# With a single administrator, the server administrator names the approver.
docker compose run --rm -T migrate node scripts/identity.mjs set-approver operator carol yes | grep 'may now approve' >/dev/null
as carol "$carol" "$base/api/v1/access-removals" | jq -e '.can_approve == true'
conn=$(as alice "$alice" -H 'Content-Type: application/json' -d '{"op":"connect","system":"github","value":"ci-two","executor":true}' "$base/api/v1/admin")
new_reader=$(echo "$conn" | jq -r .relayToken); new_exec=$(echo "$conn" | jq -r .executorToken)
curl -fsS -H "Authorization: Bearer $new_reader" -H 'Content-Type: application/json' \
  -d "$(report ACCESS_RETAINED | jq -c '.source = "github:ci-two"')" "$base/api/v1/leaver-access" | jq -e '.id'
test "$(status -H "Authorization: Bearer $new_exec" "$base/api/v1/access-removals/queue")" = 204
as alice "$alice" -H 'Content-Type: application/json' -d "{\"op\":\"revoke\",\"kind\":\"relay\",\"name\":$(echo "$conn" | jq .relayName)}" "$base/api/v1/admin" | jq -e '.revoked'
test "$(status -H "Authorization: Bearer $new_reader" -H 'Content-Type: application/json' -d "$(report NO_ACCESS)" "$base/api/v1/leaver-access")" = 403
as alice "$alice" -H 'Content-Type: application/json' -d '{"op":"enroll","device":"CI-LT-9","owner":"E104"}' "$base/api/v1/admin" | jq -e '.device == "CI-LT-9" and (.key | length) == 64 and .owner == "E104"'
as alice "$alice" "$base/api/v1/admin" | jq -e '(.identities | map(.name) | index("carol")) != null and (.connections | map(.source) | index("github:ci-two")) != null and (.events | length) >= 5'
test "$(status -u "alice:$alice" "$base/admin")" = 200

# SCIM provisioning through the app's restricted database login.
scim=$(as alice "$alice" -H 'Content-Type: application/json' -d '{"op":"create_scim_token","name":"okta"}' "$base/api/v1/admin" | jq -r .token)
user=$(curl -fsS -H "Authorization: Bearer $scim" -H 'Content-Type: application/scim+json' \
  -d '{"schemas":["urn:ietf:params:scim:schemas:core:2.0:User"],"userName":"dana@corp.test","active":true,"roles":[{"value":"analyst"}]}' "$base/scim/v2/Users")
echo "$user" | jq -e '.userName == "dana@corp.test" and .active'
curl -fsS -H "Authorization: Bearer $scim" "$base/scim/v2/Users?filter=userName%20eq%20%22dana%40corp.test%22" | jq -e '.totalResults == 1'
curl -fsS -X PATCH -H "Authorization: Bearer $scim" -H 'Content-Type: application/scim+json' \
  -d '{"schemas":["urn:ietf:params:scim:api:messages:2.0:PatchOp"],"Operations":[{"op":"Replace","path":"active","value":"False"}]}' \
  "$base/scim/v2/Users/$(echo "$user" | jq -r .id)" | jq -e '.active == false'
test "$(status -H 'Authorization: Bearer scim_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' "$base/scim/v2/Users")" = 401

# Go relay: enroll with a one-time token, then upload a signed, spooled report.
if command -v go >/dev/null; then
  gowork=$(mktemp -d)
  (cd agent && go build -o "$gowork/complyos-relay" .)
  enr=$(as alice "$alice" -H 'Content-Type: application/json' -d '{"op":"relay_enrollment","name":"go-relay","source":"github:go-org"}' "$base/api/v1/admin" | jq -r .token)
  "$gowork/complyos-relay" enroll --url "$base" --token "$enr" --identity "$gowork/identity.json"
  ! "$gowork/complyos-relay" enroll --url "$base" --token "$enr" --identity "$gowork/identity2.json" 2>/dev/null
  jq -nc --arg now "$(date -u +%FT%TZ)" '{format:"complyos.leaver-access/v1",system:"github",source:"github:go-org",observedAt:$now,coverage:{members:true},errors:[],results:[{employeeId:"E500",account:"go-user",decision:"ACCESS_RETAINED",paths:["Organization member"]}]}' > "$gowork/report.json"
  jq -n --arg id "$gowork/identity.json" --arg spool "$gowork/spool" --arg file "$gowork/report.json" \
    '{identity:$id, spool:$spool, jobs:[{type:"exec", command:["cat",$file], endpoint:"/api/v1/leaver-access"}]}' > "$gowork/relay.json"
  "$gowork/complyos-relay" once --config "$gowork/relay.json" 2>&1 | grep "uploaded 1 reports" >/dev/null
  test -z "$(ls "$gowork/spool")"
  as alice "$alice" "$base/api/v1/leaver-access" | jq -e 'any(.[]; .source == "github:go-org" and .submitted_by == "go-relay")'
  as alice "$alice" "$base/api/v1/admin" | jq -e 'any(.relayKeys[]; .relay_name == "go-relay")'
  rm -rf "$gowork"
fi

# Signed audit report: issue, verify in the app, detect tampering, verify offline.
work=$(mktemp -d)
curl -fsS -u "alice:$alice" -X POST -D "$work/headers" -o "$work/report.pdf" "$base/api/v1/reports/audit"
head -c 8 "$work/report.pdf" | grep '%PDF-1.4' >/dev/null
report_id=$(grep -i '^x-report-id:' "$work/headers" | tr -d '\r' | awk '{print $2}')
as alice "$alice" -H 'Content-Type: application/pdf' --data-binary "@$work/report.pdf" "$base/api/v1/reports/verify" | jq -e --arg id "$report_id" '.valid and .id == $id and .issuedBy == "alice"'
cp "$work/report.pdf" "$work/tampered.pdf"; printf 'x' >> "$work/tampered.pdf"
as alice "$alice" -H 'Content-Type: application/pdf' --data-binary "@$work/tampered.pdf" "$base/api/v1/reports/verify" | jq -e '.valid == false'
as alice "$alice" "$base/api/v1/reports/audit?id=$report_id&format=signature" > "$work/signature.json"
curl -fsS "$base/api/v1/reports/signing-key?format=pem" > "$work/key.pem"
node scripts/verify-report.mjs "$work/report.pdf" "$work/signature.json" "$work/key.pem"
! node scripts/verify-report.mjs "$work/tampered.pdf" "$work/signature.json" "$work/key.pem"
as alice "$alice" "$base/api/v1/reports/audit" | jq -e --arg id "$report_id" 'any(.[]; .id == $id and .summary.removalsVerified == 1)'
# Evidence vault: intact, sealed by the report, verifiable offline with the published key.
as alice "$alice" "$base/api/v1/evidence-vault" | jq -e '.valid and .entries > 10 and .lastCheckpoint.signed_by == "alice"'
as alice "$alice" "$base/api/v1/evidence-vault?export=1" > "$work/vault.json"
node scripts/verify-vault.mjs "$work/vault.json" "$work/key.pem" | grep INTACT >/dev/null
jq '.records |= with_entries(if (.value | test("E104")) then .value |= sub("E104"; "E999") else . end)' "$work/vault.json" > "$work/vault-tampered.json"
! node scripts/verify-vault.mjs "$work/vault-tampered.json" "$work/key.pem" >/dev/null
cp "$work/report.pdf" "${REPORT_COPY:-/dev/null}" 2>/dev/null || true
rm -rf "$work"
echo "Removal workflow verified end to end"
