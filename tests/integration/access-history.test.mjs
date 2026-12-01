import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { database, migrate } from "../../lib/store.mjs";
import { accessAt, timeline } from "../../lib/access-history.mjs";

test("access history answers who could read what on a date, per person, per organization", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  const pool = database();
  t.after(() => pool.end());
  await migrate();
  await pool.query("INSERT INTO organizations VALUES ('hist-org'), ('hist-other') ON CONFLICT DO NOTHING");
  const id = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
  const review = async (org, observedAt, rows) => {
    const r = { format: "complyos.access-review/v1", source: "payroll-db", observedAt, rows };
    await pool.query("INSERT INTO access_reviews(organization_id,id,source,observed_at,submitted_by,report) VALUES ($1,$2,'payroll-db',$3,'r',$4)",
      [org, id(r), observedAt, JSON.stringify(r)]);
  };
  const row = (employeeId, observed) => ({ employeeId, databaseRole: employeeId.toLowerCase(), resource: ["public", "salaries"], observed,
    evidence: { tableGrantPaths: observed === "read" ? [["finance_readers"]] : [] } });
  const leaver = async (org, system, source, observedAt, results) => {
    const r = { format: "complyos.leaver-access/v1", system, source, observedAt, coverage: {}, errors: [], results };
    await pool.query("INSERT INTO leaver_access_reports(organization_id,id,system,source,observed_at,submitted_by,report) VALUES ($1,$2,$3,$4,$5,'r',$6)",
      [org, id(r), system, source, observedAt, JSON.stringify(r)]);
    return id(r);
  };

  await review("hist-org", "2026-09-29T10:00:00Z", [row("E1", "read"), row("E2", "none")]);
  await review("hist-org", "2026-10-03T10:00:00Z", [row("E1", "none"), row("E2", "none")]);
  const gh1 = await leaver("hist-org", "github", "github:acme", "2026-09-28T09:00:00Z",
    [{ employeeId: "E1", account: "e-one", decision: "ACCESS_RETAINED", paths: ["Organization member"] }]);
  await leaver("hist-org", "github", "github:acme", "2026-10-05T09:00:00Z", [{ employeeId: "E1", account: "e-one", decision: "NO_ACCESS" }]);
  await leaver("hist-org", "aws", "aws:111122223333", "2026-10-10T09:00:00Z", [{ employeeId: "E1", account: "e-one", decision: "NO_ACCESS" }]);
  await review("hist-other", "2026-09-29T10:00:00Z", [row("X9", "read")]);
  await pool.query(`INSERT INTO access_removals(organization_id,id,employee,system,source,account,action,evidence_report,evidence_observed_at,state,proposer,reason,approver,decided_at,executed_at,verified_at,created_at)
    VALUES ('hist-org','00000000-0000-4000-8000-000000000001','E1','github','github:acme','e-one','github.remove_member',$1,'2026-09-28T09:00:00Z','verified','alice','left','bob',
      '2026-10-02T10:00:00Z','2026-10-02T11:00:00Z','2026-10-05T09:00:00Z','2026-10-02T09:00:00Z')`, [gh1]);

  // On 1 October: E1 could read payroll and was in the GitHub organization. AWS had no evidence yet.
  const oct1 = await accessAt("hist-org", { at: "2026-10-01T00:00:00Z" });
  assert.deepEqual(oct1.access.map((a) => [a.employee, a.system, a.target]).sort(),
    [["E1", "github", "github:acme"], ["E1", "postgres", "public.salaries"]]);
  assert.deepEqual(oct1.access.find((a) => a.system === "postgres").paths, [["finance_readers"]]);
  assert.deepEqual(oct1.notCovered, [{ system: "aws", source: "aws:111122223333" }], "no evidence before that date is said, not hidden");
  assert.equal(oct1.sources.find((s) => s.system === "postgres").ageHours, 38, "how old the evidence was on that date");
  assert.deepEqual((await accessAt("hist-org", { at: "2026-10-01T00:00:00Z", target: "salaries" })).access.map((a) => a.employee), ["E1"]);
  assert.deepEqual((await accessAt("hist-org", { at: "2026-10-06T00:00:00Z" })).access, [], "by 6 October both were removed");
  assert.deepEqual((await accessAt("hist-org", { at: "2026-09-01T00:00:00Z" })).sources, [], "before any evidence");
  await assert.rejects(accessAt("hist-org", { at: "not a date" }), /Invalid date/);

  // E1's history as intervals, with the removal steps.
  const e1 = await timeline("hist-org", "E1");
  const iv = (system) => e1.intervals.filter((i) => i.system === system).map((i) => [i.state, i.from.slice(0, 10), i.until?.slice(0, 10) ?? null]);
  assert.deepEqual(iv("postgres"), [["access", "2026-09-29", "2026-10-03"], ["no access", "2026-10-03", null]]);
  assert.deepEqual(iv("github"), [["access", "2026-09-28", "2026-10-05"], ["no access", "2026-10-05", null]]);
  assert.deepEqual(e1.events.map((e) => e.kind), ["removal requested", "removal approved", "removal executed", "removal verified"]);

  // Organizations never see each other's history.
  assert.deepEqual((await accessAt("hist-other", { at: "2026-10-01T00:00:00Z" })).access.map((a) => a.employee), ["X9"]);
  assert.deepEqual((await timeline("hist-other", "E1")).intervals, []);
});
