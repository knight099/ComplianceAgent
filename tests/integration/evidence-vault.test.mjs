import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { database, migrate, organizationTransaction, scopedQuery } from "../../lib/store.mjs";
import { checkpointVault, exportVault, verifyVault } from "../../lib/evidence-vault.mjs";
import { decideRemoval, proposeRemoval } from "../../lib/access-removals.mjs";
import { resetSigningKey, signingKey } from "../../lib/report-signing.mjs";

test("the evidence vault chains every record and detects tampering", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "vault-key-"));
  process.env.AUTH_MODE = "named";
  process.env.VAULT_ANCHOR_DIR = mkdtempSync(join(tmpdir(), "vault-anchor-"));
  t.after(() => delete process.env.VAULT_ANCHOR_DIR);
  resetSigningKey();
  const pool = database();
  t.after(() => pool.end());
  await migrate();
  const org = "vault-org";
  process.env.REMEDIATION_APPROVERS = JSON.stringify({ [org]: ["bob"] });
  await pool.query("INSERT INTO organizations VALUES ($1), ('vault-other') ON CONFLICT DO NOTHING", [org]);

  const report = { format: "complyos.leaver-access/v1", system: "github", source: "github:acme", observedAt: "2026-11-30T10:00:00Z",
    coverage: {}, errors: [], results: [{ employeeId: "E1", account: "jl", decision: "ACCESS_RETAINED", paths: ["Organization member"] }] };
  const id = createHash("sha256").update(JSON.stringify(report)).digest("hex");
  await scopedQuery("assessment", org, "INSERT INTO leaver_access_reports(organization_id,id,system,source,observed_at,submitted_by,report) VALUES ($1,$2,'github','github:acme',$3,'r',$4)",
    [org, id, report.observedAt, JSON.stringify(report)]);
  // More than ten entries, so ordering is numeric rather than textual ("10" after "9").
  for (const target of ["carol", "dan", "erin", "frank", "gina", "hal", "ivy", "jon", "kim"])
    await scopedQuery("assessment", org, "INSERT INTO admin_events(organization_id,actor,action,target) VALUES ($1,'alice','issue_operator',$2)", [org, target]);
  const { id: removal } = await proposeRemoval({ name: "alice", organization_id: org }, { employee: "E1", system: "github", source: "github:acme" });
  await decideRemoval({ name: "bob", organization_id: org }, { id: removal, decision: "approve" });

  let v = await verifyVault(org);
  assert.equal(v.valid, true, JSON.stringify(v.problems));
  assert.equal(v.entries, 12, "report, nine admin events, removal proposed, removal approved");
  const sealed = await checkpointVault(org, "alice");
  assert.equal(sealed.anchored, true, "the checkpoint is also written outside the database");
  // Rotating the signing key keeps earlier checkpoints valid: the old public key stays in the key ring.
  const oldKeyId = signingKey().keyId;
  const { generateKeyPairSync } = await import("node:crypto");
  writeFileSync(join(process.env.DATA_DIR, "report-signing-key.pem"), generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }));
  resetSigningKey();
  assert.notEqual(signingKey().keyId, oldKeyId, "a new key is in use");
  const rotated = await verifyVault(org);
  assert.equal(rotated.valid, true, JSON.stringify(rotated.problems));
  const { publicKeys } = await import("../../lib/report-signing.mjs");
  assert.ok(publicKeys()[oldKeyId], "the old public key is kept");
  assert.equal(sealed.seq, "12", "the checkpoint seals the real head");
  assert.equal((await verifyVault("vault-other")).entries, 0, "each organization has its own chain");

  // Offline verification of an export, with the trusted public key.
  const dir = mkdtempSync(join(tmpdir(), "vault-"));
  writeFileSync(join(dir, "export.json"), JSON.stringify(await exportVault(org)));
  // The checkpoint was signed before the rotation: the auditor passes both trusted keys.
  writeFileSync(join(dir, "key.pem"), publicKeys()[oldKeyId]);
  writeFileSync(join(dir, "new-key.pem"), signingKey().publicPem);
  assert.match(execFileSync("node", ["scripts/verify-vault.mjs", join(dir, "export.json"), join(dir, "key.pem"), join(dir, "new-key.pem")], { encoding: "utf8" }), /12 entries, 1\/1 valid checkpoints, INTACT/);
  assert.throws(() => execFileSync("node", ["scripts/verify-vault.mjs", join(dir, "export.json"), join(dir, "new-key.pem")], { stdio: "pipe" }),
    "only the new key cannot verify a checkpoint signed with the old one");

  // The application roles cannot rewrite the chain.
  await assert.rejects(organizationTransaction("assessment", org, (db) => db.query("UPDATE evidence_ledger SET operation='insert'")), { code: "42501" });
  await assert.rejects(organizationTransaction("assessment", org, (db) => db.query("DELETE FROM evidence_ledger")), { code: "42501" });

  // Tampering by someone with full database access is detected.
  await pool.query("UPDATE leaver_access_reports SET report = jsonb_set(report, '{results,0,decision}', '\"NO_ACCESS\"') WHERE organization_id=$1", [org]);
  v = await verifyVault(org);
  assert.deepEqual(v.problems.map((p) => p.problem), ["record was changed"]);
  await pool.query("DELETE FROM admin_events WHERE organization_id=$1", [org]);
  v = await verifyVault(org);
  assert.ok(v.problems.some((p) => p.problem === "record was deleted" && p.table === "admin_events"));
  await pool.query("UPDATE evidence_ledger SET snapshot = jsonb_set(snapshot, '{approver}', '\"mallory\"') WHERE organization_id=$1 AND seq=12", [org]);
  v = await verifyVault(org);
  assert.ok(v.problems.some((p) => p.seq === "12" && p.problem === "stored snapshot was altered"));
  // Rewriting the snapshot hash too breaks the chain and the signed checkpoint.
  await pool.query(`UPDATE evidence_ledger SET payload_sha256 = encode(sha256(convert_to(snapshot::text,'UTF8')),'hex') WHERE organization_id=$1 AND seq=12`, [org]);
  v = await verifyVault(org);
  assert.ok(v.problems.some((p) => p.seq === "12" && p.problem === "entry was altered"));
  await pool.query(`UPDATE evidence_ledger SET entry_hash = encode(sha256(convert_to(prev_hash||'|'||seq||'|'||source_table||'|'||source_key||'|'||operation||'|'||payload_sha256,'UTF8')),'hex') WHERE organization_id=$1 AND seq=12`, [org]);
  v = await verifyVault(org);
  assert.ok(v.problems.some((p) => p.problem === "checkpoint does not match the chain"), "only the signed checkpoint catches a fully rewritten chain");
  // Deleting the database checkpoint as well does not hide the rewrite: its copy outside the database remains.
  await pool.query("DELETE FROM ledger_checkpoints WHERE organization_id=$1", [org]);
  v = await verifyVault(org);
  assert.equal(v.anchors, 1);
  assert.ok(v.problems.some((p) => p.problem === "checkpoint kept outside the database is missing from it"));
  assert.ok(v.problems.some((p) => p.problem === "checkpoint does not match the chain"));
  writeFileSync(join(dir, "tampered.json"), JSON.stringify(await exportVault(org)));
  assert.throws(() => execFileSync("node", ["scripts/verify-vault.mjs", join(dir, "tampered.json"), join(dir, "key.pem")], { stdio: "pipe" }));
  resetSigningKey();
});
