// k6 load test for a production-size ComplyOS server.
//   k6 run -e BASE_URL=https://complyos.example.com -e OPERATOR=loadtest -e OPERATOR_PASSWORD=... \
//          -e RELAY_TOKEN=... -e PROFILE=production loadtest/complyos.js
// Profiles: smoke (1 minute, a few users), production (sustained load of a large customer),
// stress (ramps past it to find the limit). Run against a staging copy, never production data:
// relay uploads create synthetic reports with made-up employee IDs under source "loadtest:*".
// Rate limits apply per client address; set RATE_LIMIT_DISABLED=1 on the staging server, or 429s
// are counted separately (rate_limited) and do not fail the thresholds.
import http from "k6/http";
import { check, group, sleep } from "k6";
import { Counter, Trend } from "k6/metrics";
import encoding from "k6/encoding";

const BASE = (__ENV.BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const PROFILE = __ENV.PROFILE || "smoke";
const operatorAuth = "Basic " + encoding.b64encode(`${__ENV.OPERATOR || "loadtest"}:${__ENV.OPERATOR_PASSWORD || ""}`);
const relayAuth = "Bearer " + (__ENV.RELAY_TOKEN || "");
const SOURCES = Number(__ENV.SOURCES || 20);
const PEOPLE = Number(__ENV.PEOPLE || 2000);

const rateLimited = new Counter("rate_limited");
const uploadTime = new Trend("upload_duration", true);
const dashboardTime = new Trend("dashboard_duration", true);

const profiles = {
  smoke: { operators: { vus: 2, duration: __ENV.DURATION || "1m" }, relays: { rate: 1, duration: __ENV.DURATION || "1m", vus: 2 } },
  // About 300 people working in the app at once and 40 relays reporting every few minutes.
  production: { operators: { vus: 300, duration: "15m" }, relays: { rate: 10, duration: "15m", vus: 40 } },
  stress: { operators: { stages: [{ duration: "5m", target: 300 }, { duration: "10m", target: 1200 }, { duration: "5m", target: 0 }] }, relays: { rate: 40, duration: "20m", vus: 120 } },
};
const p = profiles[PROFILE];

export const options = {
  scenarios: {
    operators: p.operators.stages
      ? { executor: "ramping-vus", startVUs: 0, stages: p.operators.stages, exec: "operator" }
      : { executor: "constant-vus", vus: p.operators.vus, duration: p.operators.duration, exec: "operator" },
    relays: { executor: "constant-arrival-rate", rate: p.relays.rate, timeUnit: "1s", duration: p.relays.duration, preAllocatedVUs: p.relays.vus, exec: "relay" },
  },
  thresholds: {
    "http_req_failed{expected:yes}": ["rate<0.01"],
    "dashboard_duration": ["p(95)<800", "p(99)<2000"],
    "upload_duration": ["p(95)<1500"],
    "checks": ["rate>0.99"],
  },
};

const ok = (r) => {
  if (r.status === 429) {
    rateLimited.add(1);
    return true;
  }
  return r.status >= 200 && r.status < 300;
};
const expected = { tags: { expected: "yes" }, responseCallback: http.expectedStatuses({ min: 200, max: 299 }, 429) };

// An operator opening the main pages.
export function operator() {
  const h = { headers: { Authorization: operatorAuth }, ...expected };
  group("dashboards", () => {
    for (const path of ["/api/v1/audit", "/api/v1/leavers", "/api/v1/coverage", "/api/v1/classifications", "/api/v1/leaver-access", "/api/v1/teams", "/api/v1/frameworks"]) {
      const r = http.get(BASE + path, { ...h, tags: { ...h.tags, name: path } });
      dashboardTime.add(r.timings.duration);
      check(r, { [path + " ok"]: ok });
    }
  });
  group("access history", () => {
    const id = "LT" + Math.floor(Math.random() * PEOPLE);
    const r = http.get(`${BASE}/api/v1/access-history?employee=${id}`, { ...h, tags: { ...h.tags, name: "/api/v1/access-history?employee" } });
    dashboardTime.add(r.timings.duration);
    check(r, { "history ok": ok });
  });
  sleep(2 + Math.random() * 3);
}

// A relay uploading a leaver report (synthetic people, synthetic source).
export function relay() {
  const n = 50 + Math.floor(Math.random() * 150);
  const results = [];
  for (let i = 0; i < n; i++) {
    const retained = Math.random() < 0.1;
    results.push({ employeeId: "LT" + Math.floor(Math.random() * PEOPLE), account: "lt-" + i, decision: retained ? "ACCESS_RETAINED" : "NO_ACCESS",
      ...(retained ? { paths: ["Organization member"] } : {}) });
  }
  const unique = Object.values(Object.fromEntries(results.map((r) => [r.employeeId + r.account, r])));
  const body = JSON.stringify({
    format: "complyos.leaver-access/v1", system: "github", source: __ENV.RELAY_SOURCE || "loadtest:" + (__VU % SOURCES), observedAt: new Date().toISOString(),
    coverage: { members: true }, errors: [], summary: { leavers: unique.length, retained: unique.filter((r) => r.decision === "ACCESS_RETAINED").length, unknown: 0, noAccess: 0 }, results: unique,
  });
  const r = http.post(BASE + "/api/v1/leaver-access", body, { headers: { Authorization: relayAuth, "Content-Type": "application/json" }, ...expected, tags: { expected: "yes", name: "upload leaver report" } });
  uploadTime.add(r.timings.duration);
  check(r, { "upload ok": ok });
}
