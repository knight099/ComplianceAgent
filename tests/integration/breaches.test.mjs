import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { database, migrate, scopedQuery } from "../../lib/store.mjs";
import { breachState, impactEstimate, listBreaches, recordBreach, updateBreach } from "../../lib/breaches.mjs";
import { frameworkCoverage } from "../../lib/frameworks.mjs";
import { resetSigningKey } from "../../lib/report-signing.mjs";

test("DPDP: breach register with the 72-hour clock, impact estimate and Rule 6 controls", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "breach-key-"));
  resetSigningKey();
  const pool = database();
  t.after(() => { pool.end(); resetSigningKey(); });
  await migrate();
  const org = "breach-org";
  await pool.query("INSERT INTO organizations VALUES ($1), ('breach-other') ON CONFLICT DO NOTHING", [org]);
  const op = { name: "dpo", organization_id: org, role: "admin" };

  // Evidence: payroll classified, salaries in clear (10 000 rows), a backup copy, and a laptop scan.
  const vol = (n) => ({ estimate: n, low: n, high: n, exact: true });
  const cls = { format: "complyos.data-classification/v1", system: "postgres", source: "payroll-db", observedAt: new Date().toISOString(), coverage: { complete: true }, errors: [],
    protection: { connection: { tls: true, serverSsl: "on" } },
    entries: [
      { kind: "table", location: "public.salaries", level: "financial", categories: ["salary", "pan"], columns: [{ name: "pan", categories: [{ category: "pan", tier: "high" }] }],
        volume: { confirmed: vol(10000), candidates: vol(12000) }, protection: { rowSecurity: false, maskedColumns: [], columnGrants: [], binaryColumns: [], unprotectedColumns: ["pan"] } },
      { kind: "table", location: "public.salaries_bak", level: "financial", categories: ["pan"], columns: [], volume: { confirmed: vol(9000), candidates: vol(9000) } },
    ] };
  await scopedQuery("assessment", org, "INSERT INTO data_classifications(organization_id,id,system,source,observed_at,submitted_by,report) VALUES ($1,$2,'postgres','payroll-db',$3,'r',$4)",
    [org, "a".repeat(64), cls.observedAt, JSON.stringify(cls)]);
  await scopedQuery("evidence", org, "INSERT INTO collected_evidence(organization_id,id,observation) VALUES ($1,'scan-1',$2)",
    [org, JSON.stringify({ source: "LT-104", collector: "content-scan/1", observed: new Date().toISOString(), mode: "Imported",
      facts: [{ stats: { with_findings: 2 }, totals: { "Aadhaar number": 5 }, distinct: { "Aadhaar number": 3 }, findings: [] }] })]);

  const impact = await impactEstimate(org, ["payroll-db", "LT-104", "crm-db"]);
  const db = impact.systems.find((s) => s.system === "payroll-db");
  assert.deepEqual(db.rows, vol(10000), "production rows only; the backup copy is listed apart");
  assert.deepEqual(db.otherCopies.map((c) => c.location), ["public.salaries_bak"]);
  assert.deepEqual(db.locations[0].inClear, ["pan"]);
  assert.deepEqual(impact.systems.find((s) => s.system === "LT-104").distinct, { "Aadhaar number": 3 });
  assert.deepEqual(impact.notCollected, ["crm-db"], "a system with no evidence is named, not counted as zero");

  // The clock: discovered 80 hours ago, not reported → overdue; a gap for Rule 7.
  const b = await recordBreach(op, { title: "Payroll export emailed outside", systems: ["payroll-db"], discoveredAt: new Date(Date.now() - 80 * 3600e3).toISOString() });
  assert.equal(b.board, "overdue");
  await assert.rejects(recordBreach(op, { title: "x", discoveredAt: new Date(Date.now() + 86400e3).toISOString() }), /future/);
  await assert.rejects(updateBreach(op, { id: b.id, op: "board_notified", at: new Date(Date.now() - 90 * 3600e3).toISOString() }), /before the breach/);
  const dpdp = async () => Object.fromEntries((await frameworkCoverage(org)).find((f) => f.id === "dpdp").controls.map((c) => [c.id, c]));
  let c = await dpdp();
  assert.equal(c["Rule 7"].status, "gap");
  assert.equal(c["Rule 6(1)(a)"].status, "gap", "PAN in clear");
  assert.match(c["Rule 6(1)(a)"].evidence.find((e) => e.signal === "check:protection").detail, /columns in clear/);
  assert.equal(c["Rule 6(1)(d)"].status, "not assessed", "backups need the organization's own evidence");
  assert.equal(c["Rule 6(1)(e)"].status, "supported");

  // Reported 70 hours after discovery: in time. A 90-day retention period breaks Rule 6(1)(e).
  const ok = await recordBreach(op, { title: "Lost laptop", systems: ["LT-104"], discoveredAt: new Date(Date.now() - 75 * 3600e3).toISOString() });
  const done = await updateBreach(op, { id: ok.id, op: "board_notified", at: new Date(Date.now() - 5 * 3600e3).toISOString() });
  assert.equal(done.board, "reported in time");
  await assert.rejects(updateBreach(op, { id: ok.id, op: "board_notified" }), /Already recorded/);
  await scopedQuery("assessment", org, "INSERT INTO retention_policies(organization_id,category,days,updated_by) VALUES ($1,'ai_activity',90,'dpo')", [org]);
  c = await dpdp();
  assert.equal(c["Rule 6(1)(e)"].status, "gap");
  const list = await listBreaches(org);
  assert.deepEqual(list.map((x) => x.board).sort(), ["overdue", "reported in time"]);
  assert.deepEqual(await listBreaches("breach-other"), []);
  assert.equal(breachState({ discovered_at: new Date().toISOString() }).board, "due");
});
