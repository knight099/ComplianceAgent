import test from "node:test";
import assert from "node:assert/strict";
import { database, migrate } from "../../lib/store.mjs";
import { connectSystem, inviteOperator, listIdentities, revokeIdentity, updateOperator, decidePrivilege, adminEvents } from "../../lib/admin.mjs";
import { identify } from "../../lib/identities.mjs";
import { isGrantExecutor } from "../../lib/grant-executor-identity.mjs";
import { mayApprove } from "../../lib/access-removals.mjs";

test("self-service administration stays inside the admin's organization", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  process.env.AUTH_MODE = "named";
  const pool = database();
  t.after(() => pool.end());
  await migrate();
  await pool.query("INSERT INTO organizations VALUES ('adm-a'), ('adm-b') ON CONFLICT DO NOTHING");
  const adminA = { name: "root-a", organization_id: "adm-a", role: "admin" };
  const adminB = { name: "root-b", organization_id: "adm-b", role: "admin" };

  const { password, pendingRequest } = await inviteOperator(adminA, { name: "carol-a", role: "reviewer", canApprove: true });
  const login = () => identify(pool, "operator", "Basic " + Buffer.from("carol-a:" + password).toString("base64"));
  let carol = await login();
  assert.deepEqual([carol.organization_id, carol.role, carol.can_approve, carol.ai_enabled], ["adm-a", "reviewer", false, false],
    "the approval right waits for a second administrator");
  // One administrator cannot confirm their own request: two people are needed to create an approver.
  await assert.rejects(decidePrivilege(adminA, { id: pendingRequest, decision: "confirm" }), /second administrator/);
  await assert.rejects(decidePrivilege(adminB, { id: pendingRequest, decision: "confirm" }), /No pending request/, "another organization's admin cannot");
  await pool.query("INSERT INTO access_identities(kind,name,secret_hash,ai_enabled,organization_id,role) VALUES ('operator','root2-a',$1,true,'adm-a','admin')", ["b".repeat(64)]);
  const second = { name: "root2-a", organization_id: "adm-a", role: "admin" };
  assert.deepEqual(await decidePrivilege(second, { id: pendingRequest, decision: "confirm" }), { target: "carol-a", state: "confirmed" });
  carol = await login();
  assert.equal(carol.can_approve, true);
  assert.equal(mayApprove(carol), true, "approver right granted by two administrators");
  // Raising someone to admin also waits; lowering applies at once.
  const raise = await updateOperator(adminA, { name: "carol-a", role: "admin", canApprove: true });
  assert.ok(raise.pendingRequest);
  assert.equal((await login()).role, "reviewer");
  await assert.rejects(updateOperator(adminA, { name: "carol-a", role: "admin", canApprove: true }), /already waiting/);
  await decidePrivilege(adminA, { id: raise.pendingRequest, decision: "cancel" });

  const conn = await connectSystem(adminA, { system: "github", value: "acme-a", executor: true });
  assert.equal(conn.source, "github:acme-a");
  assert.ok(conn.env.includes("RELAY_TOKEN=" + conn.relayToken));
  const reader = await identify(pool, "relay", "Bearer " + conn.relayToken);
  const executor = await identify(pool, "relay", "Bearer " + conn.executorToken);
  assert.equal(isGrantExecutor(reader), false);
  assert.equal(isGrantExecutor(executor), true);
  await assert.rejects(connectSystem(adminA, { system: "aws", value: "not-an-account" }), /valid value/);

  assert.deepEqual((await listIdentities("adm-b")).map((i) => i.name), [], "organization B sees none of A's identities");
  await assert.rejects(revokeIdentity(adminB, { kind: "operator", name: "carol-a" }), /not found/);
  await assert.rejects(updateOperator(adminB, { name: "carol-a", role: "admin" }), /not found/);
  await assert.rejects(revokeIdentity(adminA, { kind: "operator", name: "root-a" }), /your own access/);
  await assert.rejects(updateOperator(adminA, { name: "root-a", role: "reviewer" }), /own admin role/);

  await updateOperator(adminA, { name: "carol-a", role: "analyst", canApprove: false });
  const carol2 = await identify(pool, "operator", "Basic " + Buffer.from("carol-a:" + password).toString("base64"));
  assert.deepEqual([carol2.role, carol2.can_approve, carol2.ai_enabled], ["analyst", false, true]);
  await revokeIdentity(adminA, { kind: "relay", name: conn.relayName });
  assert.equal(await identify(pool, "relay", "Bearer " + conn.relayToken), null, "revocation applies at once");
  assert.deepEqual((await adminEvents("adm-a")).map((e) => e.action).reverse(),
    ["issue_operator", "request_privilege", "confirm_privilege", "request_privilege", "cancel_privilege",
     "issue_relay", "issue_relay", "update_operator", "revoke_relay"]);

  // Laptops: per-organization names, revocation refuses uploads at once.
  const { enrollLaptop, revokeLaptop } = await import("../../lib/admin.mjs");
  const { POST: upload } = await import("../../app/api/device/route.js");
  const { createHmac } = await import("node:crypto");
  const a = await enrollLaptop(adminA, { device: "LT-1" });
  const b = await enrollLaptop(adminB, { device: "LT-1" });
  await assert.rejects(enrollLaptop(adminA, { device: "LT-1" }), /already enrolled in your organization/);
  const bundle = (enrolled, observed) => {
    const payload = Buffer.from(JSON.stringify({ mode: "Imported", status: "Observed", source: "LT-1", collector: "windows-posture/2", observed, facts: [] }));
    return new Request("https://complyos.test/api/device", { method: "POST", body: JSON.stringify({ device: "LT-1", payload: payload.toString("base64"),
      mac: createHmac("sha256", Buffer.from(enrolled.key, "hex")).update(payload).digest("hex") }) });
  };
  assert.equal((await upload(bundle(a, new Date().toISOString()))).status, 200);
  assert.equal((await upload(bundle(b, new Date().toISOString()))).status, 200, "the same name in another organization uses its own key");
  const { rows: owners } = await pool.query("SELECT organization_id FROM collected_evidence WHERE observation->>'source'='LT-1' ORDER BY organization_id");
  assert.deepEqual(owners.map((r) => r.organization_id), ["adm-a", "adm-b"]);
  await revokeLaptop(adminA, { device: "LT-1" });
  assert.equal((await upload(bundle(a, new Date(Date.now() + 1000).toISOString()))).status, 400, "a revoked laptop is refused");
  assert.equal((await upload(bundle(b, new Date(Date.now() + 2000).toISOString()))).status, 200, "the other organization's laptop still works");
  assert.deepEqual((await adminEvents("adm-b")).map((e) => e.action), ["enroll_laptop"], "organization B sees only its own events");
});
