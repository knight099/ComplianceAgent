import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { database, migrate, scopedQuery } from "../../lib/store.mjs";
import { issue } from "../../lib/identities.mjs";

test("activity: relay upload, findings from the data map, service logins, isolation, real pg_stat_statements", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  process.env.AUTH_MODE = "named";
  const pool = database();
  t.after(() => pool.end());
  await migrate();
  const org = "activity-org", other = "activity-other";
  for (const o of [org, other]) await pool.query("INSERT INTO organizations VALUES ($1) ON CONFLICT DO NOTHING", [o]);
  const adminName = "act-admin-" + randomUUID().slice(0, 6);
  const pw = await issue(pool, "operator", adminName, null, "admin", org);
  const auth = { authorization: "Basic " + Buffer.from(adminName + ":" + pw).toString("base64"), "content-type": "application/json" };
  const relayToken = await issue(pool, "relay", "payroll-relay-" + randomUUID().slice(0, 6), "payroll", undefined, org);
  const relay = { authorization: "Bearer " + relayToken, "content-type": "application/json" };
  const req = (method, headers, body) => new Request("https://acme.complyos.example/api/v1/activity", { method, headers: { origin: "https://acme.complyos.example", host: "acme.complyos.example", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const route = await import("../../app/api/v1/activity/route.js");
  const logins = await import("../../app/api/v1/activity/service-logins/route.js");

  // The data map says public.salaries holds bank account numbers.
  await pool.query("DELETE FROM data_classifications WHERE organization_id=$1", [org]);
  await pool.query("DELETE FROM activity_reports WHERE organization_id=$1", [org]);
  await pool.query("DELETE FROM connection_mappings WHERE organization_id=$1", [org]);
  await pool.query("INSERT INTO data_classifications(organization_id,id,system,source,observed_at,submitted_by,report) VALUES ($1,$2,'postgres','payroll',now(),'test',$3)",
    [org, "a".repeat(64), JSON.stringify({ entries: [{ kind: "table", location: "public.salaries", level: "financial", categories: ["bank account"] }] })]);

  const report = { format: "complyos.activity/v1", kind: "reads", source: "payroll", observedAt: new Date().toISOString(), errors: [], coverage: { complete: true },
    reads: [{ role: "asha", table: "public.salaries", rows: 40000, calls: 2 }, { role: "payroll_app", table: "public.salaries", rows: 500000, calls: 400 }] };
  assert.equal((await route.POST(req("POST", relay, { ...report, source: "hr-db" }))).status, 403, "a relay only reports for its own system");
  assert.equal((await route.POST(req("POST", relay, { ...report, reads: [{ role: "a", table: "t", rows: 1, values: [1] }] }))).status, 400);
  assert.equal((await route.POST(req("POST", { "content-type": "application/json" }, report))).status, 403);
  assert.equal((await route.POST(req("POST", relay, report))).status, 201);

  let view = await (await route.GET(req("GET", auth))).json();
  assert.deepEqual(view.findings.filter((f) => f.kind === "bulk-read").map((f) => f.account).sort(), ["asha", "payroll_app"]);

  assert.equal((await logins.POST(req("POST", auth, { source: "payroll", roles: ["payroll_app"] }))).status, 200);
  assert.equal((await logins.POST(req("POST", auth, { source: "payroll", roles: ["has space"] }))).status, 400);
  view = await (await route.GET(req("GET", auth))).json();
  assert.deepEqual(view.findings.filter((f) => f.kind === "bulk-read").map((f) => f.account), ["asha"]);
  assert.deepEqual(view.serviceLogins, [{ source: "payroll", roles: ["payroll_app"] }]);
  const logged = await scopedQuery("assessment", org, "SELECT action FROM admin_events WHERE organization_id=$1 AND action='set_service_logins'", [org]);
  assert.ok(logged.rows.length >= 1);

  // Another organization sees none of it.
  const seen = await scopedQuery("assessment", other, "SELECT count(*)::int AS n FROM activity_reports", []);
  assert.equal(seen.rows[0].n, 0);

  // Real pg_stat_statements, when the server has it loaded.
  const url = new URL(process.env.COMPLYOS_TEST_DATABASE_URL);
  const admin = new pg.Client({ connectionString: url.href });
  await admin.connect();
  t.after(() => admin.end());
  const loaded = (await admin.query("SELECT current_setting('shared_preload_libraries') ~ 'pg_stat_statements' AS on")).rows[0].on;
  if (!loaded) {
    t.diagnostic("pg_stat_statements is not preloaded on this server; skipped the live read count");
    return;
  }
  await admin.query("CREATE EXTENSION IF NOT EXISTS pg_stat_statements");
  await admin.query("DROP TABLE IF EXISTS act_salaries; CREATE TABLE act_salaries AS SELECT g AS id, 'IN00' || g AS account FROM generate_series(1, 30000) g");
  await admin.query("DROP ROLE IF EXISTS act_reader; CREATE ROLE act_reader LOGIN PASSWORD 'act-reader-pw'; GRANT SELECT ON act_salaries TO act_reader"); // gitleaks:allow
  await admin.query("GRANT pg_read_all_stats TO postgres").catch(() => {});
  const { collectPostgresReads } = await import("../../connectors/activity/postgres-reads.mjs");
  const query = (sql, p) => admin.query(sql, p);
  const first = await collectPostgresReads(query, { source: "live" });
  const reader = new pg.Client({ connectionString: Object.assign(new URL(url.href), { username: "act_reader", password: "act-reader-pw" }).href }); // gitleaks:allow
  await reader.connect();
  await reader.query("SELECT * FROM act_salaries");
  await reader.query("SELECT id FROM act_salaries WHERE id <= 5000");
  await reader.end();
  const second = await collectPostgresReads(query, { source: "live", previous: first.totals });
  const hit = second.report.reads.find((r) => r.role === "act_reader" && r.table === "public.act_salaries");
  assert.ok(hit, JSON.stringify(second.report));
  assert.equal(hit.rows, 35000);
  assert.ok(!JSON.stringify(second.report).includes("IN00"), "no values in the report");
  await admin.query("DROP TABLE act_salaries; DROP ROLE act_reader");
});
