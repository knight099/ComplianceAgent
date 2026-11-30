import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { database, migrate, organizationTransaction, scopedQuery } from "../../lib/store.mjs";
import { placeHold, releaseHold, runRetention, setPolicy } from "../../lib/retention.mjs";
import { verifyVault } from "../../lib/evidence-vault.mjs";
import { resetSigningKey } from "../../lib/report-signing.mjs";

test("retention deletes old evidence, respects legal holds and keeps the vault intact", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "ret-key-"));
  resetSigningKey();
  const pool = database();
  t.after(() => pool.end());
  await migrate();
  const org = "ret-org";
  await pool.query("INSERT INTO organizations VALUES ($1) ON CONFLICT DO NOTHING", [org]);
  const admin = { name: "alice", organization_id: org };
  const add = async (employee, source, daysAgo) => {
    const at = new Date(Date.now() - daysAgo * 86400000).toISOString();
    const report = { observedAt: at, results: [{ employeeId: employee, decision: "NO_ACCESS" }] };
    const id = createHash("sha256").update(JSON.stringify(report) + source).digest("hex");
    await scopedQuery("assessment", org, "INSERT INTO leaver_access_reports(organization_id,id,system,source,observed_at,submitted_by,report) VALUES ($1,$2,'github',$3,$4,'r',$5)",
      [org, id, source, at, JSON.stringify(report)]);
  };
  await add("E1", "github:acme", 400);   // old, free to delete
  await add("E2", "github:acme", 400);   // old, under an employee hold
  await add("E3", "github:legal", 400);  // old, under a source hold
  await add("E4", "github:acme", 10);    // recent
  const count = async () => (await pool.query("SELECT count(*)::int AS n FROM leaver_access_reports WHERE organization_id=$1", [org])).rows[0].n;

  assert.deepEqual(await runRetention(org, "alice", false), [], "no policy means nothing is deleted");
  await assert.rejects(setPolicy(admin, { category: "leaver_checks", days: 5 }), /between 30 and 3650/);
  await setPolicy(admin, { category: "leaver_checks", days: 365 });
  await placeHold(admin, { name: "Case 14", reason: "litigation", scope: "employee:E2" });
  await placeHold(admin, { name: "Regulator", reason: "inquiry", scope: "source:github:legal" });
  await assert.rejects(placeHold(admin, { name: "x", reason: "", scope: "everything" }), /Scope/);

  const preview = await runRetention(org, "alice", true);
  assert.deepEqual(preview.map((r) => [r.category, r.expired, r.held, r.purged]), [["leaver_checks", 3, 2, 1]]);
  assert.equal(await count(), 4, "a preview deletes nothing");
  await runRetention(org, "alice", false);
  assert.equal(await count(), 3);

  let vault = await verifyVault(org);
  assert.equal(vault.valid, true, "authorized deletions are recorded, so the vault still verifies: " + JSON.stringify(vault.problems));
  const purges = await pool.query("SELECT snapshot->>'purged_by' AS by FROM evidence_ledger WHERE organization_id=$1 AND operation='purge'", [org]);
  assert.deepEqual(purges.rows.map((r) => r.by), ["alice"]);

  // Releasing a hold makes its records eligible; an unrecorded deletion is still tampering.
  const { rows: [hold] } = await pool.query("SELECT id FROM legal_holds WHERE organization_id=$1 AND scope='employee:E2'", [org]);
  await releaseHold(admin, { id: hold.id });
  await runRetention(org, "retention-schedule", false, "monitor");
  assert.equal(await count(), 2);
  await pool.query("DELETE FROM leaver_access_reports WHERE organization_id=$1 AND report->'results'->0->>'employeeId'='E4'", [org]);
  vault = await verifyVault(org);
  assert.deepEqual(vault.problems.map((p) => p.problem), ["record was deleted"]);

  // A hold on everything stops all deletion.
  await placeHold(admin, { name: "Freeze", reason: "audit", scope: "all" });
  const frozen = await runRetention(org, "alice", true);
  assert.equal(frozen[0].purged, 0);
  resetSigningKey();
});
