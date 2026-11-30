import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { database, migrate, scopedQuery } from "../../lib/store.mjs";
import { frameworkCoverage, saveFramework } from "../../lib/frameworks.mjs";
import { approvePlan } from "../../lib/audit-workflow.mjs";
import { planAudit } from "../../lib/policy-planner.mjs";
import { resetSigningKey } from "../../lib/report-signing.mjs";

test("framework coverage follows the evidence", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "fw-key-"));
  resetSigningKey();
  const pool = database();
  t.after(() => pool.end());
  await migrate();
  const org = "fw-org";
  await pool.query("INSERT INTO organizations VALUES ($1), ('fw-other') ON CONFLICT DO NOTHING", [org]);
  const iso = (fw) => fw.find((f) => f.id === "iso27001").controls;
  const status = (fw, id) => iso(fw).find((c) => c.id === id).status;

  let fw = await frameworkCoverage(org);
  assert.equal(status(fw, "A.5.14"), "not assessed", "nothing is claimed without an audit plan and evidence");

  const docs = [{ name: "privacy.md", text: "Files with personal data must never be shared through a public link." }];
  await approvePlan({ name: "alice", organization_id: org }, { plan: await planAudit(docs), docs });
  const review = (findings) => ({ format: "complyos.sharing-review/v1", system: "m365", source: "m365:contoso", observedAt: new Date(Date.now() + 1000).toISOString(),
    coverage: { complete: true }, errors: [], stats: {}, summary: { withPersonalData: findings.length, notInspected: 0 }, findings });
  const insert = async (r) => scopedQuery("assessment", org, "INSERT INTO sharing_reviews(organization_id,id,source,observed_at,submitted_by,report) VALUES ($1,$2,$3,$4,'r',$5)",
    [org, createHash("sha256").update(JSON.stringify(r)).digest("hex"), r.source, r.observedAt, JSON.stringify(r)]);
  await insert(review([{ driveId: "d", itemId: "i", name: "x.docx", links: [], categories: { email: 1 }, decision: "PUBLIC_WITH_PERSONAL_DATA" }]));
  fw = await frameworkCoverage(org);
  assert.equal(status(fw, "A.5.14"), "gap", "a public file with personal data is a gap for information transfer");
  assert.equal(status(fw, "A.8.12"), "gap");

  await new Promise((r) => setTimeout(r, 1100));
  await insert(review([]));
  fw = await frameworkCoverage(org);
  assert.equal(status(fw, "A.5.14"), "supported", "a clean re-scan supports the control");

  const rbi = JSON.parse(readFileSync("docs/frameworks/rbi-template.json", "utf8"));
  await saveFramework({ name: "alice", organization_id: org }, rbi);
  assert.ok((await frameworkCoverage(org)).some((f) => f.id === "rbi-it-governance" && !f.builtIn));
  assert.ok(!(await frameworkCoverage("fw-other")).some((f) => f.id === "rbi-it-governance"), "custom frameworks are per organization");
  resetSigningKey();
});
