import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { database, migrate, scopedQuery } from "../../lib/store.mjs";
import { issue } from "../../lib/identities.mjs";
import { loadPersonCase } from "../../lib/person-case.mjs";
import { createTeam, setTeamMember, assignSource } from "../../lib/teams.mjs";

test("person investigation: evidence from every system, filtered by team, logged as AI activity", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  process.env.AUTH_MODE = "named";
  const pool = database();
  t.after(() => pool.end());
  await migrate();
  const org = "person-org";
  await pool.query("INSERT INTO organizations VALUES ($1) ON CONFLICT DO NOTHING", [org]);
  const put = async (system, source, results) => {
    const r = { format: "complyos.leaver-access/v1", system, source, observedAt: new Date().toISOString(), coverage: { a: true }, errors: [], results };
    await scopedQuery("assessment", org, "INSERT INTO leaver_access_reports(organization_id,id,system,source,observed_at,submitted_by,report) VALUES ($1,$2,$3,$4,$5,'r',$6)",
      [org, createHash("sha256").update(JSON.stringify(r)).digest("hex"), system, source, r.observedAt, JSON.stringify(r)]);
  };
  await put("github", "github:acme", [{ employeeId: "E7", account: "e7-gh", decision: "ACCESS_RETAINED", paths: ["Organization member"] }]);
  await put("mysql", "mysql:payroll", [{ employeeId: "E7", account: "e7@%", decision: "ACCESS_RETAINED", paths: ["Account can sign in"] }]);
  const cls = { format: "complyos.data-classification/v1", system: "mysql", source: "mysql:payroll", observedAt: new Date().toISOString(), coverage: { complete: true }, errors: [],
    entries: [{ kind: "table", location: "payroll.salaries", level: "financial", categories: ["salary"],
      columns: [{ name: "contact", categories: [{ category: "email", by: "content", tier: "medium", ratio: 0.8 }] }],
      allColumns: [{ name: "contact", type: "varchar" }, { name: "emp_uid_no", type: "varchar" }] }] };
  await scopedQuery("assessment", org, "INSERT INTO data_classifications(organization_id,id,system,source,observed_at,submitted_by,report) VALUES ($1,$2,'mysql','mysql:payroll',$3,'r',$4)",
    [org, "e".repeat(64), cls.observedAt, JSON.stringify(cls)]);

  const all = await loadPersonCase(org, "E7");
  assert.deepEqual(all.person.systems.map((s) => s.system).sort(), ["github", "mysql"]);
  assert.deepEqual(all.exposure, [{ source: "mysql:payroll", tables: [{ location: "payroll.salaries", level: "financial", categories: ["salary"] }] }]);
  assert.equal(await loadPersonCase(org, "nobody"), null);

  // HR team sees only its database.
  const admin = { name: "root", organization_id: org, role: "admin" };
  await createTeam(admin, { id: "hr", name: "HR" });
  const pw = await issue(pool, "operator", "hr-lead", null, "analyst", org);
  await setTeamMember(admin, { team: "hr", operator: "hr-lead", role: "member" });
  await assignSource(admin, { source: "mysql:payroll", team: "hr" });
  const { POST } = await import("../../app/api/v1/people/investigate/route.js");
  const res = await POST(new Request("https://c.test/api/v1/people/investigate", { method: "POST",
    headers: { authorization: "Basic " + Buffer.from("hr-lead:" + pw).toString("base64"), "content-type": "application/json" }, body: JSON.stringify({ employee: "E7" }) }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.mode, "rules");
  assert.ok(body.findings.some((f) => /mysql/.test(f.statement)) && !body.findings.some((f) => /github/.test(f.statement)), "HR's view leaves out Engineering's GitHub");
  // D6 suggestions on the same team's database: names and context only.
  const { POST: suggest } = await import("../../app/api/v1/classifications/suggest/route.js");
  const auth = { authorization: "Basic " + Buffer.from("hr-lead:" + pw).toString("base64"), "content-type": "application/json" };
  const sres = await suggest(new Request("https://c.test/x", { method: "POST", headers: auth, body: JSON.stringify({ source: "mysql:payroll" }) }));
  const sbody = await sres.json();
  assert.deepEqual(sbody.suggestions.suggestions.map((x) => [x.column, x.category]), [["emp_uid_no", "aadhaar"]]);
  assert.equal(sbody.triage.decisions[0].kind, "real record");
  assert.equal((await suggest(new Request("https://c.test/x", { method: "POST", headers: auth, body: JSON.stringify({ source: "github:acme" }) }))).status, 403);
  const { rows } = await scopedQuery("assessment", org, "SELECT operation, mode FROM ai_activity WHERE organization_id=$1 ORDER BY recorded_at", [org]);
  assert.deepEqual(rows.map((r) => [r.operation, r.mode]).sort(), [["investigate_person", "rules"], ["suggest_classification", "rules"], ["triage_matches", "rules"]]);
});
