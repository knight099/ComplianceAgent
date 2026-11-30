import test from "node:test";
import assert from "node:assert/strict";
import { database, migrate } from "../../lib/store.mjs";
import { connectSystem, inviteOperator, listIdentities, revokeIdentity, updateOperator, adminEvents } from "../../lib/admin.mjs";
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

  const { password } = await inviteOperator(adminA, { name: "carol-a", role: "reviewer", canApprove: true });
  const carol = await identify(pool, "operator", "Basic " + Buffer.from("carol-a:" + password).toString("base64"));
  assert.deepEqual([carol.organization_id, carol.role, carol.can_approve, carol.ai_enabled], ["adm-a", "reviewer", true, false]);
  assert.equal(mayApprove(carol), true, "approver right granted in the app");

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
    ["issue_operator", "issue_relay", "issue_relay", "update_operator", "revoke_relay"]);
  assert.deepEqual(await adminEvents("adm-b"), []);
});
