import test from "node:test";
import assert from "node:assert/strict";
import { database, migrate, organizationTransaction, scopedQuery } from "../../lib/store.mjs";
import { latestLeaverReports, otherSystemAccess } from "../../lib/leaver-access.mjs";

test("leaver access reports stay within their organization and the latest wins", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  const pool = database();
  t.after(() => pool.end());
  await migrate();
  const orgs = ["leaver-east", "leaver-west"];
  await pool.query("INSERT INTO organizations VALUES ($1), ($2) ON CONFLICT DO NOTHING", orgs);
  const insert = (org, id, at, decision) => scopedQuery("assessment", org,
    "INSERT INTO leaver_access_reports(organization_id,id,system,source,observed_at,submitted_by,report) VALUES ($1,$2,'github','github:acme',$3,'relay',$4)",
    [org, id.repeat(64), at, JSON.stringify({ observedAt: at, results: [{ employeeId: "E1", decision, account: "e1", paths: decision === "ACCESS_RETAINED" ? ["Organization member"] : [] }] })]);
  await insert(orgs[0], "a", "2026-11-01T00:00:00Z", "ACCESS_RETAINED");
  await insert(orgs[0], "b", "2026-11-02T00:00:00Z", "NO_ACCESS");
  await insert(orgs[1], "c", "2026-11-01T00:00:00Z", "ACCESS_RETAINED");
  assert.equal((await latestLeaverReports(orgs[0])).length, 1);
  assert.deepEqual((await otherSystemAccess(orgs[0], "E1")).map((x) => x.decision), ["NO_ACCESS"]);
  assert.deepEqual((await otherSystemAccess(orgs[1], "E1")).map((x) => x.decision), ["ACCESS_RETAINED"]);
  await assert.rejects(organizationTransaction("assessment", orgs[1], (c) => c.query(
    "INSERT INTO leaver_access_reports(organization_id,id,system,source,observed_at,submitted_by,report) VALUES ($1,$2,'aws','aws:1','2026-11-01','x','{}')",
    [orgs[0], "d".repeat(64)])), { code: "42501" });
});
