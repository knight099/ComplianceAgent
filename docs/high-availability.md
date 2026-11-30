# High availability and monitoring

## What keeps ComplyOS running

| Part | How it survives a failure |
| --- | --- |
| App | Stateless. Run two or more replicas behind a health-checked load balancer. Sessions, SAML replay protection, device keys, relay keys and all evidence are in PostgreSQL, so any replica can serve any request. |
| Load balancer | Checks `/api/health` every 5 seconds, takes unhealthy replicas out, and retries a failed request on another replica for up to 10 seconds. |
| Collection monitor | Run two. A PostgreSQL advisory lock lets exactly one work, and the other takes over within about 15 seconds if the active one stops. |
| Database | Use a managed PostgreSQL 17 with a standby in another zone and point-in-time recovery (Amazon RDS or Aurora, Google Cloud SQL, Azure Database for PostgreSQL). Set `DATABASE_URL` and the runtime login passwords as usual. |
| Report and vault signing key | Keep it in your secrets manager and mount it read-only on every replica with `REPORT_SIGNING_KEY_FILE`, so all replicas sign with the same key. |
| Relays | They queue reports, encrypted, while ComplyOS is unreachable and upload them later without duplicates. |

**Targets** with a managed multi-zone database and two or more app replicas:
- **Recovery point (RPO):** about 5 minutes or better, from the database provider's point-in-time recovery. Relays also re-send anything that was not acknowledged.
- **Recovery time (RTO):** under 1 minute for an app replica failure (the load balancer stops using it at once). For a database zone failure, it is the provider's failover time, typically 1–2 minutes.

## One host, two replicas

```sh
docker compose -f compose.yaml -f compose.ha.yaml up -d --build --wait
```

This runs two app replicas, two collection monitors (one standing by) and a Caddy load balancer on `127.0.0.1:3000`, which you can change with `HA_PORT`. Add `compose.https.yaml` or your own HTTPS front end for real traffic. One host still fails as one host. For hardware failures, use the multi-host layout below.

## Several hosts

1. Create a managed PostgreSQL instance with high availability and point-in-time recovery enabled. Run the `migrate` job once from any host.
2. On each host, run only the `app` and `collection-monitor` services from `compose.yaml`, with the same `.env` (database URL and passwords). The signing key comes from `REPORT_SIGNING_KEY_FILE`.
3. Put your cloud load balancer in front:
   - health check: `GET /api/health`, healthy on 200;
   - TLS terminated at the load balancer;
   - forwarded headers: `X-Forwarded-For` and `X-Forwarded-Host`.
4. Rate limits are kept per replica. With N replicas, a client can reach up to N times the documented limit. If that matters, also set limits on your load balancer or WAF.

Installations created before laptop keys moved into the database: run `docker compose exec app node scripts/evidence.mjs import-device-keys` once to copy the key file into the database.

## Monitoring

**App metrics.** Set `METRICS_TOKEN` on the app. Prometheus then scrapes `GET /api/metrics` with `Authorization: Bearer <token>`. The metrics are:
- process uptime, memory and event-loop delay;
- database health, query time and connection-pool state;
- removals by state, expiring approvals and abandoned execution attempts;
- overdue verifications and open collection alerts;
- sources reporting in the last 24 hours, relays and sessions;
- evidence-vault size and the age of its last seal.

The metrics carry counts only, with no organization names or personal data.

**HTTP metrics.** The Caddy load balancer and the hosted edge expose request counts, status codes and latency per address on `:9180/metrics`, inside the Docker network only.

**Prometheus and alerts.** `deploy/monitoring/` has a ready setup:

```sh
echo "$METRICS_TOKEN" > deploy/monitoring/metrics-token
docker compose -f compose.yaml -f compose.ha.yaml -f deploy/monitoring/compose.monitoring.yaml up -d
```

`alerts.yml` has 13 alerts, all validated with `promtool`:
- an app replica down, or no replica up;
- database down, or its connection pool exhausted;
- event loop overloaded;
- more than 5% server errors, or slow responses;
- removals failing or reopened;
- executors repeatedly losing contact;
- an overdue verification;
- no relay reporting for 24 hours;
- the evidence vault not sealed for 2 days;
- SIEM or ticketing delivery failing for 30 minutes.

Point `alertmanager.yml` at your on-call tool. Logs are already JSON with request IDs, so they can go straight into your log platform.

## Tested in CI

The **High availability failover** job (`scripts/ci-ha.sh`):
1. Starts two replicas and two monitors.
2. Checks that metrics are protected and served, and that exactly one monitor is active.
3. Stops one app replica during 240 continuous authenticated requests and requires **zero failures**.
4. Stops the active monitor and checks that the standby takes over.
