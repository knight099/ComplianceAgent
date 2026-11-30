import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { database, migrate, scopedQuery } from "../../lib/store.mjs";
import { approvePlan, auditStatus } from "../../lib/audit-workflow.mjs";
import { planAudit } from "../../lib/policy-planner.mjs";

test("audit status follows the approved plan through evidence, findings and fixes", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  const pool = database();
  t.after(() => pool.end());
  await migrate();
  const org = "audit-org";
  await pool.query("INSERT INTO organizations VALUES ($1), ('audit-other') ON CONFLICT DO NOTHING", [org]);
  const empty = await auditStatus(org);
  assert.equal(empty.plan, null);
  assert.equal(empty.steps.policies, "current");

  const docs = [{ name: "exit.md", text: "Disable GitHub accounts of leavers within 24 hours." }];
  await approvePlan({ name: "alice", organization_id: org }, { plan: await planAudit(docs), docs });
  let s = await auditStatus(org);
  assert.equal(s.plan.approvedBy, "alice");
  assert.deepEqual(s.evidence.map((e) => [e.id, e.state]), [["hr", "missing"], ["entra", "missing"], ["aws", "missing"], ["github", "missing"], ["iga", "missing"]]);
  assert.equal(s.steps.collect, "current");

  const report = { observedAt: new Date(Date.now() + 1000).toISOString(), results: [{ employeeId: "E1", account: "jl", decision: "ACCESS_RETAINED", paths: ["Organization member"] }] };
  const id = createHash("sha256").update(JSON.stringify(report)).digest("hex");
  await scopedQuery("assessment", org, "INSERT INTO leaver_access_reports(organization_id,id,system,source,observed_at,submitted_by,report) VALUES ($1,$2,'github','github:acme',$3,'r',$4)",
    [org, id, report.observedAt, JSON.stringify(report)]);
  s = await auditStatus(org, new Date(Date.now() + 2000));
  assert.equal(s.evidence.find((e) => e.id === "github").state, "collected");
  assert.equal(s.findings[0].open, 1);
  assert.equal(s.findings[0].ready, false, "HR, Entra and AWS are still missing");
  assert.equal(s.fixes.peopleWithOpenAccess, 1);
  assert.equal(s.steps.fix, "current");

  const other = await auditStatus("audit-other");
  assert.equal(other.plan, null, "plans are per organization");
});
