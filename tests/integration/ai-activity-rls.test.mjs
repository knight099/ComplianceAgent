import test from "node:test";
import assert from "node:assert/strict";
import { database, migrate, organizationTransaction } from "../../lib/store.mjs";
import { recordAiActivity, recentAiActivity } from "../../lib/ai-activity.mjs";

test("AI activity is recorded and readable only within its organization", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  const pool = database();
  t.after(() => pool.end());
  await migrate();
  const orgs = ["ai-north", "ai-south"];
  await pool.query("INSERT INTO organizations VALUES ($1), ($2) ON CONFLICT DO NOTHING", orgs);
  await Promise.all(orgs.map((org) =>
    recordAiActivity(org, { actor: "analyst@" + org, operation: "investigate", mode: "model", outcome: "ok", modelCalls: 3 })));
  for (const [i, org] of orgs.entries()) {
    const rows = await recentAiActivity(org);
    assert.deepEqual(rows.map((r) => r.actor), ["analyst@" + org]);
    await assert.rejects(
      organizationTransaction("assessment", org, (c) => c.query(
        "INSERT INTO ai_activity(organization_id,id,actor,operation,mode,outcome) VALUES ($1,gen_random_uuid(),'x','plan','rules','ok')",
        [orgs[1 - i]])),
      { code: "42501" },
    );
    const del = organizationTransaction("assessment", org, (c) => c.query("DELETE FROM ai_activity"));
    await assert.rejects(del, { code: "42501" }, "the audit trail is append-only for the app");
  }
});
