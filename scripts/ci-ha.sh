#!/usr/bin/env bash
# High-availability check: two app replicas and two monitors behind the load balancer.
# Stops one replica under continuous traffic and expects no failed requests, checks that exactly
# one monitor is active, and that metrics are served.
set -euo pipefail
export COMPOSE_PROJECT_NAME="ha-ci-$(openssl rand -hex 6)"
for variable in POSTGRES_PASSWORD APP_DB_PASSWORD WORKER_DB_PASSWORD OPERATOR_PASSWORD RELAY_TOKEN METRICS_TOKEN; do
  printf -v "$variable" '%s' "$(openssl rand -hex 32)"; export "$variable"
done
export AUTH_MODE=shared HA_PORT=3300 ALERT_WEBHOOK_URL='' COMPLYOS_MONITOR_ORGANIZATION=installation
dc() { docker compose -f compose.yaml -f compose.ha.yaml "$@"; }
trap 'dc down --volumes --remove-orphans' EXIT
[ "${SKIP_BUILD:-}" = 1 ] || dc build
dc up -d --no-build --wait --wait-timeout 240
base=http://127.0.0.1:$HA_PORT
test "$(dc ps -q app | wc -l)" = 2
curl -fsS --retry 10 --retry-delay 2 --retry-all-errors "$base/api/health" | jq -e '.database == "ok"'

# Metrics: protected, and exposed by every replica.
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/metrics")" = 401
curl -fsS -H "Authorization: Bearer $METRICS_TOKEN" "$base/api/metrics" | grep -q '^complyos_db_up 1$'
dc exec -T lb wget -qO- http://127.0.0.1:9180/metrics | grep -q caddy_http_request

# Exactly one monitor works; the other stands by.
sleep 20
active=0; standby=0
for c in $(dc ps -q collection-monitor); do
  if docker logs "$c" 2>&1 | grep -q "standing by"; then standby=$((standby+1)); else active=$((active+1)); fi
done
test "$active" = 1 && test "$standby" = 1

# Continuous traffic while one app replica is stopped and started again.
fails=0; total=0
( for i in $(seq 1 240); do
    code=$(curl -s -o /dev/null -w '%{http_code}' -u "operator:$OPERATOR_PASSWORD" "$base/api/v1/assessments")
    echo "$code"; sleep 0.05
  done ) > /tmp/ha-codes.txt &
traffic=$!
sleep 3
victim=$(dc ps -q app | head -1)
docker stop -t 2 "$victim" >/dev/null
sleep 5
docker start "$victim" >/dev/null
wait $traffic
total=$(wc -l < /tmp/ha-codes.txt); fails=$(grep -vc '^200$' /tmp/ha-codes.txt || true)
echo "requests: $total, failed: $fails"
test "$fails" = 0

# Failover of the monitor: stop the active one, the standby takes over.
for c in $(dc ps -q collection-monitor); do
  docker logs "$c" 2>&1 | grep -q "standing by" || active_monitor=$c
done
docker stop -t 2 "$active_monitor" >/dev/null
sleep 25
dc ps -q collection-monitor | while read -r c; do [ "$c" = "$active_monitor" ] || docker logs "$c" 2>&1 | grep -q "monitor took over"; done
echo "High availability verified"
