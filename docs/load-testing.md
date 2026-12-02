# Load testing

`loadtest/complyos.js` is a [k6](https://k6.io) script for checking that a production-size ComplyOS server keeps up before a customer goes live. Run it against a **staging copy**, never against production: relay uploads create synthetic leaver reports (made-up employee IDs `LT…`, sources `loadtest:*`).

## What it simulates

| Scenario | What each virtual user does |
| --- | --- |
| `operators` | Opens the audit, people, coverage, data map, leaver checks, teams and framework pages, then a person's access history; pauses 2–5 seconds |
| `relays` | Uploads a leaver report of 50–200 synthetic people at a fixed arrival rate |

## Profiles

| `PROFILE` | Operators | Relay uploads | Duration |
| --- | --- | --- | --- |
| `smoke` (default) | 2 | 1 per second | 1 minute |
| `production` | 300 at once | 10 per second (about 40 relays) | 15 minutes |
| `stress` | ramps to 1,200 | 40 per second | 20 minutes |

## Pass criteria (thresholds)

- Failed requests below 1% (429 responses are counted separately as `rate_limited`).
- Page APIs: 95th percentile under 800 ms, 99th under 2 s.
- Report uploads: 95th percentile under 1.5 s.

## Running it

1. Create an operator for the test (Settings → people, role analyst) and use the installation `RELAY_TOKEN`, or a relay credential bound to one source with `-e RELAY_SOURCE=<that source>`.
2. On the staging server set `RATE_LIMIT_DISABLED=1` for the run (all virtual users share one address), and turn it back on afterwards.
3. Run:

```sh
k6 run -e BASE_URL=https://staging.complyos.example.com -e OPERATOR=loadtest -e OPERATOR_PASSWORD=... \
       -e RELAY_TOKEN=... -e PROFILE=production loadtest/complyos.js
# without installing k6:
docker run --rm -i --network host -v "$PWD/loadtest:/scripts:ro" grafana/k6:0.57.0 run -e BASE_URL=... -e PROFILE=smoke /scripts/complyos.js
```

4. Watch the database while it runs (`docker compose exec db psql -U complyos -c "select * from pg_stat_activity"`), and the app's `/api/metrics` if `METRICS_TOKEN` is set. With `OTEL_EXPORTER_OTLP_ENDPOINT` set, slow requests show their database calls as spans.
5. Afterwards remove the synthetic reports: `delete from leaver_access_reports where source like 'loadtest:%';` on the staging database.

Results from a real production-size server go into [production-readiness.md](production-readiness.md); this repository's CI only runs the smoke profile against a local stack.
