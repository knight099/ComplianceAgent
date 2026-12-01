import test from "node:test";
import assert from "node:assert/strict";
import { ScrubbingExporter, scrubAttributes } from "../lib/otel.mjs";

test("spans carry no query strings, SQL, headers or addresses", () => {
  const out = scrubAttributes({
    "url.full": "https://complyos.example.com/api/v1/access-history?employee=E1001&at=2026-10-01",
    "http.target": "/api/v1/leaver-access?employee=E1001",
    "url.query": "employee=E1001",
    "db.statement": "SELECT * FROM access_facts WHERE employee = $1",
    "db.query.text": "SELECT 1", "db.query.parameter.0": "E1001", "db.user": "complyos_app",
    "http.request.header.authorization": ["Bearer x"], "user_agent.original": "Mozilla", "client.address": "10.0.0.5", "network.peer.address": "10.0.0.5",
    "http.request.method": "GET", "http.response.status_code": 200, "db.system": "postgresql",
  });
  assert.deepEqual(out, {
    "url.full": "https://complyos.example.com/api/v1/access-history", "http.target": "/api/v1/leaver-access",
    "http.request.method": "GET", "http.response.status_code": 200, "db.system": "postgresql",
  });
});

test("the exporter scrubs every span before the real exporter sees it", async () => {
  const seen = [];
  const exporter = new ScrubbingExporter({ export: (spans, done) => { seen.push(...spans); done({ code: 0 }); }, shutdown: async () => {} });
  const span = { name: "GET /api/v1/people?employee=E9", attributes: { "url.full": "https://x/a?b=c", "db.statement": "SELECT" }, events: [{ name: "e", attributes: { "url.query": "q" } }] };
  await new Promise((r) => exporter.export([span], r));
  assert.deepEqual(seen[0].attributes, { "url.full": "https://x/a" });
  assert.deepEqual(seen[0].events[0].attributes, {});
  assert.equal(seen[0].name, "GET /api/v1/people");
});

test("tracing stays off without an endpoint", async () => {
  const { startTracing } = await import("../lib/otel.mjs");
  assert.equal(startTracing({}), null);
});

test("a relay process exports scrubbed spans and propagates trace context to the app", async (t) => {
  const { createServer } = await import("node:http");
  const { spawn } = await import("node:child_process");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, resolve } = await import("node:path");
  const listen = (handler) => new Promise((ok) => { const s = createServer(handler); s.listen(0, "127.0.0.1", () => ok(s)); });
  const bodies = [];
  const collector = await listen(async (req, res) => {
    let b = Buffer.alloc(0);
    for await (const c of req) b = Buffer.concat([b, c]);
    bodies.push({ type: req.headers["content-type"], body: b });
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  let traceparent = null;
  const app = await listen((req, res) => { traceparent = req.headers.traceparent ?? null; res.end("ok"); });
  t.after(() => { collector.close(); app.close(); });
  const dir = mkdtempSync(join(tmpdir(), "otel-"));
  const script = join(dir, "relay.mjs");
  writeFileSync(script, `await fetch("http://127.0.0.1:${app.address().port}/api/v1/leaver-access?employee=E1001&token=secret");`);
  await new Promise((ok, fail) => {
    const child = spawn(process.execPath, ["--import", resolve("lib/otel-register.mjs"), script], {
      env: { ...process.env, OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${collector.address().port}`, OTEL_SERVICE_NAME: "complyos-relay",
        OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: "http/json", OTEL_BSP_SCHEDULE_DELAY: "50" },
      stdio: ["ignore", "ignore", "inherit"],
    });
    child.on("exit", (code) => (code === 0 ? ok() : fail(Error("exit " + code))));
  });
  assert.match(traceparent ?? "", /^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/, "the app receives the relay's trace context");
  const exported = bodies.map((b) => b.body.toString("utf8")).join("\n");
  assert.ok(exported.includes("complyos-relay"), "spans were exported");
  assert.ok(exported.includes("/api/v1/leaver-access"), "the route path is kept");
  for (const secret of ["E1001", "token=secret", "employee="]) assert.ok(!exported.includes(secret), secret + " must not be exported");
});
