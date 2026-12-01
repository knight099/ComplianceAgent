import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { database, migrate, organizationTransaction, scopedQuery } from "../../lib/store.mjs";
import {
  completeRemoval, decideRemoval, leaseRemoval, listRemovals, proposeRemoval, renewLease, verifyRemovals,
} from "../../lib/access-removals.mjs";
import { leaverOverview } from "../../lib/leavers.mjs";

const org = "removal-org";
after(() => database().end());
const report = (decision, observedAt, account = "jordan-lee") => ({
  format: "complyos.leaver-access/v1", system: "github", source: "github:acme", observedAt, coverage: { members: true }, errors: [],
  results: [{ employeeId: "E1", account, decision, ...(decision === "ACCESS_RETAINED" ? { paths: ["Organization member"] } : {}) }],
});
async function upload(r) {
  const payload = JSON.stringify(r);
  const id = createHash("sha256").update(payload).digest("hex");
  return organizationTransaction("assessment", org, async (db) => {
    await db.query(`INSERT INTO leaver_access_reports(organization_id,id,system,source,observed_at,submitted_by,report)
      VALUES ($1,$2,$3,$4,$5,'reader',$6)`, [org, id, r.system, r.source, r.observedAt, payload]);
    return verifyRemovals(org, id, r, db);
  });
}

test("two-person removal, source-bound execution and independent verification", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  process.env.AUTH_MODE = "named";
  process.env.REMEDIATION_APPROVERS = JSON.stringify({ [org]: ["alice", "bob"] });
  const pool = database();
  await migrate();
  await pool.query("INSERT INTO organizations VALUES ($1), ('other-org') ON CONFLICT DO NOTHING", [org]);
  const alice = { name: "alice", organization_id: org };
  const bob = { name: "bob", organization_id: org };
  const mallory = { name: "mallory", organization_id: org };
  const executor = { name: "gh-exec", organization_id: org, source: "github:acme" };
  const wrongExecutor = { name: "aws-exec", organization_id: org, source: "aws:123456789012" };

  await assert.rejects(proposeRemoval(alice, { employee: "E1", system: "github", source: "github:acme" }), /does not show retained/);
  await upload(report("ACCESS_RETAINED", "2026-11-30T10:00:00Z"));
  const { id } = await proposeRemoval(alice, { employee: "E1", system: "github", source: "github:acme", reason: "left" });
  await assert.rejects(proposeRemoval(bob, { employee: "E1", system: "github", source: "github:acme" }), /already in progress/);
  assert.equal(await leaseRemoval(executor), null, "nothing runs before approval");
  await assert.rejects(decideRemoval(alice, { id, decision: "approve" }), /second person/);
  await assert.rejects(decideRemoval(mallory, { id, decision: "approve" }), /not an authorized approver/);
  await decideRemoval(bob, { id, decision: "approve" });
  await assert.rejects(decideRemoval(bob, { id, decision: "approve" }), /already been decided/);

  assert.equal(await leaseRemoval(wrongExecutor), null, "an executor for another source cannot take it");
  const work = await leaseRemoval(executor);
  assert.deepEqual([work.action, work.account], ["github.remove_member", "jordan-lee"]);
  await assert.rejects(completeRemoval(wrongExecutor, { id, outcome: "executed" }), /No active lease/);
  // The holder can extend its lease while a long action runs; nobody else can, and no second lease is handed out.
  const before = (await pool.query("SELECT lease_until FROM access_removals WHERE id=$1", [id])).rows[0].lease_until;
  await pool.query("UPDATE access_removals SET lease_until = now() + interval '10 seconds' WHERE id=$1", [id]);
  const renewed = await renewLease(executor, { id });
  assert.ok(new Date(renewed.leaseUntil) > new Date(Date.now() + 200 * 1000), "renewed for the full lease period");
  await assert.rejects(renewLease({ ...executor, name: "other-exec" }, { id }), /No active lease/);
  assert.equal(await leaseRemoval(executor), null, "a renewed lease is not handed out again");
  assert.ok(before);
  await completeRemoval(executor, { id, outcome: "executed", detail: "removed organization membership" });

  // A report collected before execution cannot verify it; an unknown result keeps waiting.
  assert.deepEqual(await upload(report("NO_ACCESS", "2026-11-30T09:00:00Z")), { verified: 0, reopened: 0 });
  assert.deepEqual(await upload(report("UNKNOWN", new Date(Date.now() + 1000).toISOString())), { verified: 0, reopened: 0 });
  assert.deepEqual(await upload(report("NO_ACCESS", new Date(Date.now() + 2000).toISOString())), { verified: 1, reopened: 0 });
  assert.equal((await listRemovals(org, "E1"))[0].state, "verified");

  // A second removal whose re-check still finds access is reopened.
  await upload(report("ACCESS_RETAINED", new Date(Date.now() + 3000).toISOString()));
  const second = await proposeRemoval(alice, { employee: "E1", system: "github", source: "github:acme" });
  await decideRemoval(bob, { id: second.id, decision: "approve" });
  await leaseRemoval(executor);
  await completeRemoval(executor, { id: second.id, outcome: "executed" });
  assert.deepEqual(await upload(report("ACCESS_RETAINED", new Date(Date.now() + 4000).toISOString())), { verified: 0, reopened: 1 });

  const people = await leaverOverview(org);
  const e1 = people.find((p) => p.employeeId === "E1");
  assert.equal(e1.status, "access open");
  assert.equal(e1.systems[0].removal.state, "reopened");
  assert.equal(e1.systems[0].canPropose, true, "a reopened removal can be requested again");

  // A leaver with two retained accounts in one source gets a removal for each.
  const two = { ...report("ACCESS_RETAINED", new Date(Date.now() + 5000).toISOString()),
    results: ["iam-user", "sso-user"].map((account) => ({ employeeId: "E9", account, decision: "ACCESS_RETAINED", paths: ["Organization member"] })) };
  const twoId = createHash("sha256").update(JSON.stringify(two)).digest("hex");
  await organizationTransaction("assessment", org, (db) => db.query(`INSERT INTO leaver_access_reports(organization_id,id,system,source,observed_at,submitted_by,report)
    VALUES ($1,$2,'github','github:acme',$3,'reader',$4)`, [org, twoId, two.observedAt, JSON.stringify(two)]));
  const both = await proposeRemoval(alice, { employee: "E9", system: "github", source: "github:acme" });
  assert.equal(both.ids.length, 2);
  assert.deepEqual((await listRemovals(org, "E9")).map((r) => r.account).sort(), ["iam-user", "sso-user"]);
  await assert.rejects(proposeRemoval(alice, { employee: "E9", system: "github", source: "github:acme" }), /already in progress/);

  assert.deepEqual(await listRemovals("other-org"), [], "other organizations see nothing");
  const crossOrg = await organizationTransaction("assessment", "other-org", (db) =>
    db.query("UPDATE access_removals SET state='approved' WHERE organization_id=$1", [org]));
  assert.equal(crossOrg.rowCount, 0, "another organization cannot change these removals");
});

test("public link fix: two-person approval and verification only by a complete re-scan", async (t) => {
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  process.env.AUTH_MODE = "named";
  process.env.REMEDIATION_APPROVERS = JSON.stringify({ [org]: ["alice", "bob"] });
  const pool = database();
  await migrate();
  const { proposeSharingFix, verifySharingFixes } = await import("../../lib/access-removals.mjs");
  const alice = { name: "alice", organization_id: org }, bob = { name: "bob", organization_id: org };
  const executor = { name: "m365-exec", organization_id: org, source: "m365:contoso" };
  const review = (findings, complete, observedAt) => ({ format: "complyos.sharing-review/v1", system: "m365", source: "m365:contoso",
    observedAt, coverage: { complete }, errors: [], stats: {}, summary: {}, findings });
  const file = { driveId: "d1", itemId: "f1", name: "Benefits.docx", webUrl: "https://x", links: [{ id: "p1", scope: "anonymous" }], categories: { email: 1 }, decision: "PUBLIC_WITH_PERSONAL_DATA" };
  async function upload(r) {
    const payload = JSON.stringify(r);
    const id = createHash("sha256").update(payload).digest("hex");
    return organizationTransaction("assessment", org, async (db) => {
      await db.query("INSERT INTO sharing_reviews(organization_id,id,source,observed_at,submitted_by,report) VALUES ($1,$2,$3,$4,'reader',$5)",
        [org, id, r.source, r.observedAt, payload]);
      return verifySharingFixes(org, id, r, db);
    });
  }
  await upload(review([file], true, new Date().toISOString()));
  await assert.rejects(proposeSharingFix(alice, { source: "m365:contoso", driveId: "d1", itemId: "nope" }), /does not show/);
  const { id } = await proposeSharingFix(alice, { source: "m365:contoso", driveId: "d1", itemId: "f1" });
  await assert.rejects(decideRemoval(alice, { id, decision: "approve" }), /second person/);
  await decideRemoval(bob, { id, decision: "approve" });
  const work = await leaseRemoval(executor);
  assert.deepEqual([work.action, work.account, work.target.name], ["m365.remove_anyone_links", "d1/f1", "Benefits.docx"]);
  await completeRemoval(executor, { id, outcome: "executed", detail: "removed 1 link" });
  const later = (ms) => new Date(Date.now() + ms).toISOString();
  assert.deepEqual(await upload(review([], false, later(1000))), { verified: 0, reopened: 0 }, "a partial scan proves nothing");
  assert.deepEqual(await upload(review([], true, later(2000))), { verified: 1, reopened: 0 });
});

test("approvals expire and a crashed executor's work is journaled and retried", async (t) => {
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  process.env.AUTH_MODE = "named";
  process.env.REMEDIATION_APPROVERS = JSON.stringify({ [org]: ["alice", "bob"] });
  const pool = database();
  await migrate();
  const { listAttempts } = await import("../../lib/access-removals.mjs");
  const alice = { name: "alice", organization_id: org }, bob = { name: "bob", organization_id: org };
  const executor = { name: "gh-exec", organization_id: org, source: "github:acme" };
  const later = (ms) => new Date(Date.now() + ms).toISOString();

  // Expiry: an approval not started in time cannot run and can be requested again.
  await upload(report("ACCESS_RETAINED", later(10000), "expired-user"));
  const stale = await proposeRemoval(alice, { employee: "E1", system: "github", source: "github:acme" });
  await decideRemoval(bob, { id: stale.id, decision: "approve" });
  await pool.query("UPDATE access_removals SET approval_expires_at = now() - interval '1 minute' WHERE id=$1", [stale.id]);
  assert.equal(await leaseRemoval(executor), null, "an expired approval is never executed");
  assert.equal((await listRemovals(org)).find((r) => r.id === stale.id).state, "expired");

  // Crash: the first attempt never reports back; the second attempt finishes the job.
  const fresh = await proposeRemoval(alice, { employee: "E1", system: "github", source: "github:acme" });
  await decideRemoval(bob, { id: fresh.id, decision: "approve" });
  const first = await leaseRemoval(executor);
  assert.deepEqual([first.id, first.attempt, first.idempotencyKey], [fresh.id, 1, fresh.id]);
  await pool.query("UPDATE access_removals SET lease_until = now() - interval '1 second' WHERE id=$1", [fresh.id]);
  await pool.query("UPDATE removal_attempts SET lease_until = now() - interval '1 second' WHERE removal_id=$1", [fresh.id]);
  const second = await leaseRemoval(executor);
  assert.equal(second.attempt, 2);
  await completeRemoval(executor, { id: fresh.id, outcome: "executed", detail: "no access found at execution time" });
  const journal = await listAttempts(org, fresh.id);
  assert.deepEqual(journal.map((a) => [a.attempt, a.outcome]), [[1, "abandoned"], [2, "executed"]]);
  assert.match(journal[0].detail, /retried/);

  const { verifyVault } = await import("../../lib/evidence-vault.mjs");
  const vault = await verifyVault(org);
  assert.deepEqual(vault.problems, [], "the vault, including every attempt, is intact");
  const ledger = await pool.query("SELECT count(*)::int AS n FROM evidence_ledger WHERE organization_id=$1 AND source_table='removal_attempts'", [org]);
  assert.ok(ledger.rows[0].n >= 4, "attempt starts and outcomes are recorded in the vault");
});

test("MySQL accounts go through the same two-person removal and verification", async () => {
  const alice = { name: "alice", organization_id: org };
  const bob = { name: "bob", organization_id: org };
  const executor = { name: "my-exec", organization_id: org, source: "mysql:payroll" };
  const my = (decision, observedAt) => ({
    format: "complyos.leaver-access/v1", system: "mysql", source: "mysql:payroll", observedAt, coverage: { accounts: true, privileges: true, roles: true }, errors: [],
    results: [{ employeeId: "E9", account: "asha@%", decision, ...(decision === "ACCESS_RETAINED" ? { paths: ["Account can sign in", "SELECT on schema payroll"] } : {}) }],
  });
  await upload(my("ACCESS_RETAINED", new Date().toISOString()));
  const { id } = await proposeRemoval(alice, { employee: "E9", system: "mysql", source: "mysql:payroll", reason: "left" });
  await decideRemoval(bob, { id, decision: "approve" });
  const work = await leaseRemoval(executor);
  assert.deepEqual([work.action, work.account], ["mysql.lock_account", "asha@%"]);
  await completeRemoval(executor, { id, outcome: "executed", detail: "locked the account; ended 1 open session" });
  assert.deepEqual(await upload(my("NO_ACCESS", new Date(Date.now() + 1000).toISOString())), { verified: 1, reopened: 0 });
});

test("SQL Server logins go through the same two-person removal and verification", async () => {
  const alice = { name: "alice", organization_id: org };
  const bob = { name: "bob", organization_id: org };
  const executor = { name: "ms-exec", organization_id: org, source: "sqlserver:payroll" };
  const ms = (decision, observedAt) => ({
    format: "complyos.leaver-access/v1", system: "sqlserver", source: "sqlserver:payroll", observedAt, coverage: { logins: true, server: true, databases: true }, errors: [],
    results: [{ employeeId: "E10", account: "CONTOSO\\ravi", decision, ...(decision === "ACCESS_RETAINED" ? { paths: ["Login can sign in"] } : {}) }],
  });
  await upload(ms("ACCESS_RETAINED", new Date().toISOString()));
  const { id } = await proposeRemoval(alice, { employee: "E10", system: "sqlserver", source: "sqlserver:payroll" });
  await decideRemoval(bob, { id, decision: "approve" });
  const work = await leaseRemoval(executor);
  assert.deepEqual([work.action, work.account], ["sqlserver.disable_login", "CONTOSO\\ravi"]);
  await completeRemoval(executor, { id, outcome: "executed" });
  assert.deepEqual(await upload(ms("NO_ACCESS", new Date(Date.now() + 1000).toISOString())), { verified: 1, reopened: 0 });
});

test("Okta users go through the same two-person removal and verification", async () => {
  const executor = { name: "okta-exec", organization_id: org, source: "okta:acme.okta.com" };
  const ok = (decision, observedAt) => ({
    format: "complyos.leaver-access/v1", system: "okta", source: "okta:acme.okta.com", observedAt, coverage: { users: true, assignments: true }, errors: [],
    results: [{ employeeId: "E11", account: "asha@acme.com", decision, ...(decision === "ACCESS_RETAINED" ? { paths: ["Okta user is ACTIVE and can sign in"] } : {}) }],
  });
  await upload(ok("ACCESS_RETAINED", new Date().toISOString()));
  const { id } = await proposeRemoval({ name: "alice", organization_id: org }, { employee: "E11", system: "okta", source: "okta:acme.okta.com" });
  await decideRemoval({ name: "bob", organization_id: org }, { id, decision: "approve" });
  assert.equal((await leaseRemoval(executor)).action, "okta.suspend_user");
  await completeRemoval(executor, { id, outcome: "executed" });
  assert.deepEqual(await upload(ok("NO_ACCESS", new Date(Date.now() + 1000).toISOString())), { verified: 1, reopened: 0 });
});

test("Active Directory accounts go through the same two-person removal and verification", async () => {
  const executor = { name: "ad-exec", organization_id: org, source: "ad:corp.example.com" };
  const r = (decision, observedAt) => ({
    format: "complyos.leaver-access/v1", system: "ad", source: "ad:corp.example.com", observedAt, coverage: { accounts: true, groups: true }, errors: [],
    results: [{ employeeId: "E12", account: "asha", decision, ...(decision === "ACCESS_RETAINED" ? { paths: ["Account is enabled and can sign in to the domain"] } : {}) }],
  });
  await upload(r("ACCESS_RETAINED", new Date().toISOString()));
  const { id } = await proposeRemoval({ name: "alice", organization_id: org }, { employee: "E12", system: "ad", source: "ad:corp.example.com" });
  await decideRemoval({ name: "bob", organization_id: org }, { id, decision: "approve" });
  assert.equal((await leaseRemoval(executor)).action, "ad.disable_account");
  await completeRemoval(executor, { id, outcome: "executed" });
  assert.deepEqual(await upload(r("NO_ACCESS", new Date(Date.now() + 1000).toISOString())), { verified: 1, reopened: 0 });
});

test("Snowflake users go through the same two-person removal and verification", async () => {
  const executor = { name: "sf-exec", organization_id: org, source: "snowflake:myorg-acct" };
  const r = (decision, observedAt) => ({
    format: "complyos.leaver-access/v1", system: "snowflake", source: "snowflake:myorg-acct", observedAt, coverage: { users: true, grants: true }, errors: [],
    results: [{ employeeId: "E13", account: "ASHA", decision, ...(decision === "ACCESS_RETAINED" ? { paths: ["User can sign in"] } : {}) }],
  });
  await upload(r("ACCESS_RETAINED", new Date().toISOString()));
  const { id } = await proposeRemoval({ name: "alice", organization_id: org }, { employee: "E13", system: "snowflake", source: "snowflake:myorg-acct" });
  await decideRemoval({ name: "bob", organization_id: org }, { id, decision: "approve" });
  assert.equal((await leaseRemoval(executor)).action, "snowflake.disable_user");
  await completeRemoval(executor, { id, outcome: "executed" });
  assert.deepEqual(await upload(r("NO_ACCESS", new Date(Date.now() + 1000).toISOString())), { verified: 1, reopened: 0 });
});
