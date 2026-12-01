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
  assert.deepEqual(s.evidence.map((e) => [e.id, e.state]), [["hr", "missing"], ["entra", "missing"], ["aws", "missing"], ["github", "missing"], ["iga", "not configured"]]);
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

  // One fresh GitHub organization cannot hide another that stopped reporting.
  const old = { observedAt: new Date(Date.now() - 3 * 86400000).toISOString(), results: [] };
  await scopedQuery("assessment", org, "INSERT INTO leaver_access_reports(organization_id,id,system,source,observed_at,submitted_by,report) VALUES ($1,$2,'github','github:legacy',$3,'r',$4)",
    [org, createHash("sha256").update(JSON.stringify(old)).digest("hex"), old.observedAt, JSON.stringify(old)]);
  s = await auditStatus(org, new Date(Date.now() + 2000));
  const gh = s.evidence.find((e) => e.id === "github");
  assert.equal(gh.sources, 2);
  assert.notEqual(gh.state, "collected");
  assert.deepEqual(gh.staleSources, ["github:legacy"]);

  // HR freshness comes from the HR export date in the reports, not from another system's upload.
  const withHr = { observedAt: new Date(Date.now() + 1000).toISOString(), hrObserved: new Date(Date.now() - 5 * 86400000).toISOString(), results: [] };
  await scopedQuery("assessment", org, "INSERT INTO leaver_access_reports(organization_id,id,system,source,observed_at,submitted_by,report) VALUES ($1,$2,'entra','entra:contoso',$3,'r',$4)",
    [org, createHash("sha256").update(JSON.stringify(withHr)).digest("hex"), withHr.observedAt, JSON.stringify(withHr)]);
  s = await auditStatus(org, new Date(Date.now() + 2000));
  assert.equal(s.evidence.find((e) => e.id === "entra").state, "collected");
  assert.equal(s.evidence.find((e) => e.id === "hr").state, "before plan", "a 5-day-old HR export predates the plan");

  // Laptops: an enrolled laptop that never reported is missing evidence, and open laptop findings keep the fix step open.
  const docs2 = [{ name: "devices.md", text: "All laptops must use device encryption (BitLocker or FileVault)." }];
  const org2 = "audit-laptops";
  await pool.query("INSERT INTO organizations VALUES ($1) ON CONFLICT DO NOTHING", [org2]);
  await approvePlan({ name: "alice", organization_id: org2 }, { plan: await planAudit(docs2), docs: docs2 });
  await scopedQuery("assessment", org2, "INSERT INTO device_keys(device,organization_id,key,enrolled_by) VALUES ('LT-1',$1,$2,'alice'),('LT-2',$1,$2,'alice')",
    [org2, "a".repeat(64)]);
  const posture = (device, protection) => ({ source: device, collector: "windows-posture/2", observed: new Date(Date.now() + 1000).toISOString(), mode: "Imported",
    facts: [{ signal: "bitlocker-os-volume", protection }] });
  await scopedQuery("evidence", org2, "INSERT INTO collected_evidence(organization_id,id,observation) VALUES ($1,$2,$3)",
    [org2, "ev-lt1", JSON.stringify(posture("LT-1", "Unencrypted"))]);
  s = await auditStatus(org2, new Date(Date.now() + 2000));
  const dev = s.evidence.find((e) => e.id === "devices");
  assert.equal(dev.state, "incomplete");
  assert.deepEqual(dev.missingSources, ["LT-2"]);
  const laptops = s.findings.find((f) => f.id === "laptops");
  assert.equal(laptops.open, 1);
  assert.equal(laptops.unknown, 1, "the silent laptop is unknown");
  assert.equal(s.steps.fix, "current", "an unencrypted laptop keeps the fix step open");

  // ManageEngine Endpoint Central reports LT-2 encrypted and a new LT-3 without readable encryption.
  const me = (device, protection, os) => ({ source: device, collector: "manageengine/1", observed: new Date(Date.now() + 1500).toISOString(), mode: "Imported",
    status: protection === "Unknown" ? "Unknown" : "Observed", via: "manageengine:it", os, facts: [{ signal: "disk-encryption", protection }] });
  await scopedQuery("evidence", org2, "INSERT INTO collected_evidence(organization_id,id,observation) VALUES ($1,'ev-me2',$2),($1,'ev-me3',$3)",
    [org2, JSON.stringify(me("LT-2", "Encrypted", "Windows 11")), JSON.stringify(me("LT-3", "Unknown", "macOS 15"))]);
  s = await auditStatus(org2, new Date(Date.now() + 3000));
  const dev2 = s.evidence.find((e) => e.id === "devices");
  assert.deepEqual(dev2.missingSources, [], "ManageEngine evidence covers the enrolled laptop");
  const laptops2 = s.findings.find((f) => f.id === "laptops");
  assert.equal(laptops2.open, 1, "LT-1 still unencrypted");
  assert.equal(laptops2.unknown, 1, "LT-3 encryption not readable");

  // CrowdStrike says LT-2's sensor reported later: that is not encryption evidence and must not replace it.
  await scopedQuery("evidence", org2, "INSERT INTO collected_evidence(organization_id,id,observation) VALUES ($1,'ev-cs2',$2)",
    [org2, JSON.stringify({ source: "LT-2", collector: "crowdstrike/1", observed: new Date(Date.now() + 2500).toISOString(), mode: "Imported", status: "Observed",
      via: "crowdstrike:us1", facts: [{ signal: "edr-sensor", status: "reporting" }] })]);
  s = await auditStatus(org2, new Date(Date.now() + 3500));
  const laptops3 = s.findings.find((f) => f.id === "laptops");
  assert.deepEqual([laptops3.open, laptops3.unknown], [1, 1], "the EDR record changed nothing in the encryption check");

  const other = await auditStatus("audit-other");
  assert.equal(other.plan, null, "plans are per organization");
});
