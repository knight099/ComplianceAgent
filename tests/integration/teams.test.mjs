import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { database, migrate } from "../../lib/store.mjs";
import { issue } from "../../lib/identities.mjs";
import { assignSource, connectForTeam, createTeam, setTeamMember, teamCompliance, visibleSources } from "../../lib/teams.mjs";

test("teams own their systems: managers connect their own, members see their own, organizations stay apart", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  process.env.AUTH_MODE = "named";
  const pool = database();
  t.after(() => pool.end());
  await migrate();
  const org = "teams-org";
  await pool.query("INSERT INTO organizations VALUES ($1), ('teams-other') ON CONFLICT DO NOTHING", [org]);
  const pw = {};
  for (const [name, role] of [["root", "admin"], ["priya", "analyst"], ["ravi", "reviewer"], ["eng", "reviewer"], ["loner", "reviewer"]])
    pw[name] = await issue(pool, "operator", name, null, role, org);
  const admin = { name: "root", organization_id: org, role: "admin" };
  const as = (name, role = "reviewer") => ({ name, organization_id: org, role });

  await assert.rejects(createTeam(as("priya", "analyst"), { id: "hr", name: "HR" }), /Only administrators/);
  await createTeam(admin, { id: "hr", name: "Human Resources" });
  await createTeam(admin, { id: "eng", name: "Engineering" });
  await setTeamMember(admin, { team: "hr", operator: "priya", role: "manager" });
  await setTeamMember(admin, { team: "hr", operator: "ravi", role: "member" });
  await setTeamMember(admin, { team: "eng", operator: "eng", role: "member" });
  await assert.rejects(setTeamMember(admin, { team: "hr", operator: "nobody", role: "member" }), /not found/);

  // HR's manager connects the payroll database for HR; members and other teams' people cannot.
  const conn = await connectForTeam(as("priya", "analyst"), { team: "hr", system: "postgres", value: "payroll-db" });
  assert.equal(conn.source, "payroll-db");
  assert.equal(conn.team, "hr");
  await assert.rejects(connectForTeam(as("ravi"), { team: "hr", system: "github", value: "acme" }), /team's managers/);
  await assert.rejects(connectForTeam(as("priya", "analyst"), { team: "eng", system: "github", value: "acme" }), /team's managers/);
  await assignSource(admin, { source: "github:acme", team: "eng" });

  // Evidence for both systems.
  const id = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
  const gh = { format: "complyos.leaver-access/v1", system: "github", source: "github:acme", observedAt: new Date().toISOString(), coverage: {}, errors: [],
    results: [{ employeeId: "E1", account: "e1", decision: "ACCESS_RETAINED", paths: ["Organization member"] }] };
  await pool.query("INSERT INTO leaver_access_reports(organization_id,id,system,source,observed_at,submitted_by,report) VALUES ($1,$2,'github','github:acme',$3,'r',$4)",
    [org, id(gh), gh.observedAt, JSON.stringify(gh)]);
  const cls = { format: "complyos.data-classification/v1", system: "postgres", source: "payroll-db", observedAt: new Date().toISOString(), coverage: { complete: true }, errors: [],
    entries: [{ kind: "table", location: "public.salaries", level: "financial", categories: ["salary"], columns: [{ name: "salary", categories: [{ category: "salary", by: "name" }] }] }] };
  await pool.query("INSERT INTO data_classifications(organization_id,id,system,source,observed_at,submitted_by,report) VALUES ($1,$2,'postgres','payroll-db',$3,'r',$4)",
    [org, id(cls), cls.observedAt, JSON.stringify(cls)]);

  assert.deepEqual([...await visibleSources(as("ravi"))], ["payroll-db"]);
  assert.deepEqual([...await visibleSources(as("eng"))], ["github:acme"]);
  assert.equal(await visibleSources(as("loner")), null, "people in no team keep the organization-wide view");
  assert.equal(await visibleSources(admin), null);

  const hrView = await teamCompliance(as("ravi"));
  assert.deepEqual(hrView.map((x) => x.id), ["hr"], "a member sees only their own team");
  assert.equal(hrView[0].systems.find((s) => s.source === "payroll-db").open, 1, "one sensitive table without an access review");
  assert.deepEqual((await teamCompliance(admin)).map((x) => x.id).sort(), ["eng", "hr"]);

  // Through the real API handlers, with real sign-in.
  const basic = (n) => ({ authorization: "Basic " + Buffer.from(n + ":" + pw[n]).toString("base64") });
  const { GET: leaverGet } = await import("../../app/api/v1/leaver-access/route.js");
  const { GET: classGet } = await import("../../app/api/v1/classifications/route.js");
  const { POST: removalPost } = await import("../../app/api/v1/access-removals/route.js");
  const sources = async (handler, who) => (await (await handler(new Request("https://c.test/x", { headers: basic(who) }))).json()).map((r) => r.source);
  assert.deepEqual(await sources(leaverGet, "eng"), ["github:acme"]);
  assert.deepEqual(await sources(leaverGet, "ravi"), [], "HR does not see Engineering's GitHub");
  assert.deepEqual(await sources(classGet, "ravi"), ["payroll-db"]);
  assert.deepEqual(await sources(classGet, "eng"), []);
  assert.deepEqual(await sources(leaverGet, "loner"), ["github:acme"]);
  const propose = await removalPost(new Request("https://c.test/x", { method: "POST", headers: { ...basic("ravi"), "content-type": "application/json" },
    body: JSON.stringify({ op: "propose", employee: "E1", system: "github", source: "github:acme" }) }));
  assert.equal(propose.status, 403, "a team member cannot act on another team's system");

  // Other organizations see none of this.
  assert.deepEqual(await teamCompliance({ name: "x", organization_id: "teams-other", role: "admin" }), []);
});
