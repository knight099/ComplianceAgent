import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { database, migrate, scopedQuery } from "../../lib/store.mjs";
import { issue } from "../../lib/identities.mjs";
import { canaryResults, coverage, plantCanary, removeCanary } from "../../lib/coverage.mjs";

test("coverage counts every known system, and canaries catch blind spots", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  process.env.AUTH_MODE = "named";
  const pool = database();
  t.after(() => pool.end());
  await migrate();
  const org = "coverage-org";
  await pool.query("INSERT INTO organizations VALUES ($1), ('coverage-other') ON CONFLICT DO NOTHING", [org]);
  const now = new Date();
  const ago = (d) => new Date(now.getTime() - d * 864e5).toISOString();

  // Laptops: two enrolled (one reports), one known only from ManageEngine (reports, but 10 days old).
  await scopedQuery("assessment", org, "INSERT INTO device_keys(device,organization_id,key,enrolled_by) VALUES ('LT-1',$1,$2,'a'),('LT-2',$1,$2,'a')", [org, "a".repeat(64)]);
  const ev = (o) => scopedQuery("evidence", org, "INSERT INTO collected_evidence(organization_id,id,observation) VALUES ($1,$2,$3)",
    [org, createHash("sha256").update(JSON.stringify(o)).digest("hex"), JSON.stringify(o)]);
  await ev({ source: "LT-1", collector: "windows-posture/2", observed: ago(1), mode: "Imported", facts: [{ signal: "bitlocker-os-volume", protection: "On" }] });
  await ev({ source: "ME-7", collector: "manageengine/1", via: "manageengine:ec", observed: ago(10), mode: "Imported", facts: [{ signal: "disk-encryption", protection: "Encrypted" }] });
  await ev({ source: "LT-1", collector: "content-scan/1", observed: ago(1), mode: "Imported",
    facts: [{ stats: { inspected: 5 }, totals: { aadhaar: 1 }, findings: [{ file: "folder-1/hr/canary.xlsx", categories: { aadhaar: 1 } }] }] });

  // Data systems: a relay credential that never reported, and a classified database.
  await issue(pool, "relay", "gh-reader", "github:acme", null, org);
  await issue(pool, "relay", "me-reader", "manageengine:ec", null, org);
  const cls = { format: "complyos.data-classification/v1", system: "postgres", source: "payroll", observedAt: ago(-0.0001), coverage: { complete: true }, errors: [],
    entries: [{ kind: "table", location: "public.salaries", level: "financial", categories: ["salary"], columns: [] }] };

  let c = await coverage(org, now);
  assert.equal(c.laptops.estimated, 3, "enrolled + endpoint manager");
  assert.equal(c.laptops.posture, 1, "ME-7 is older than the window, LT-2 never reported");
  assert.deepEqual(c.laptops.notCovered, ["LT-2", "ME-7"]);
  assert.equal(c.laptops.scanned, 1);
  assert.deepEqual(c.systems.notCovered, ["github:acme"], "the endpoint manager counts through its laptops, not as a data system");
  assert.equal(c.headline, "Scanned 1 of an estimated 4 systems");

  // Canaries: planted after the database scan → waiting; after the next scan → missed or found.
  const admin = { name: "root", organization_id: org, role: "admin" };
  const db = await plantCanary(admin, { kind: "table", source: "payroll", location: "public.customers", category: "aadhaar" });
  const lap = await plantCanary(admin, { kind: "laptop-file", source: "LT-1", location: "folder-1/hr/canary.xlsx", category: "aadhaar" });
  await assert.rejects(plantCanary(admin, { kind: "table", source: "payroll", location: "x", category: "Aadhaar 1234" }), /kind of value/);
  let r = await canaryResults(org);
  assert.deepEqual(r.map((x) => x.result), ["waiting", "waiting"]);

  await new Promise((ok) => setTimeout(ok, 10));
  cls.observedAt = new Date().toISOString();
  await scopedQuery("assessment", org, "INSERT INTO data_classifications(organization_id,id,system,source,observed_at,submitted_by,report) VALUES ($1,$4,'postgres','payroll',$2,'r',$3)",
    [org, cls.observedAt, JSON.stringify(cls), "c".repeat(64)]);
  await ev({ source: "LT-1", collector: "content-scan/1", observed: new Date().toISOString(), mode: "Imported",
    facts: [{ stats: { inspected: 5 }, totals: { aadhaar: 1 }, findings: [{ file: "folder-1/hr/canary.xlsx", categories: { aadhaar: 1 } }] }] });
  r = await canaryResults(org);
  assert.equal(r.find((x) => x.id === db.id).result, "missed", "the database scan did not find the planted Aadhaar");
  assert.equal(r.find((x) => x.id === lap.id).result, "found");

  // A laptop known only to CrowdStrike joins the denominator, without encryption evidence.
  await ev({ source: "CS-9", collector: "crowdstrike/1", via: "crowdstrike:us1", observed: ago(0.5), mode: "Imported", facts: [{ signal: "edr-sensor", status: "reporting" }] });
  c = await coverage(org, now);
  assert.ok(c.laptops.notCovered.includes("CS-9"));
  assert.ok(!c.systems.notCovered.includes("crowdstrike:us1"), "the EDR source counts through its laptops");
  assert.equal(c.systems.covered, 1, "payroll now reported");
  assert.equal(c.headline, "Scanned 2 of an estimated 6 systems");

  // Team members see their own systems only; canaries of other teams cannot be removed.
  c = await coverage(org, now, new Set(["LT-1", "payroll"]));
  assert.equal(c.estimated, 2);
  await assert.rejects(removeCanary(admin, db.id, new Set(["LT-1"])), /another team/);
  await removeCanary(admin, db.id);
  assert.equal((await canaryResults(org)).length, 1);
  assert.deepEqual(await canaryResults("coverage-other"), []);

  // C2: the Entra relay uploads the app inventory; operators read it back.
  const entraToken = await issue(pool, "relay", "entra-apps", "entra:contoso", null, org);
  const { POST: appsPost, GET: appsGet } = await import("../../app/api/v1/oauth-apps/route.js");
  const inv = { format: "complyos.oauth-apps/v1", system: "entra", source: "entra:contoso", observedAt: new Date().toISOString(), coverage: { complete: true }, errors: [],
    summary: { apps: 1, high: 1, thirdParty: 1 },
    apps: [{ appId: "a1", name: "QuickMail Sync", publisher: "QuickMail", verifiedPublisher: false, owner: "third-party", enabled: true, risk: "high",
      reasons: ["can use Mail.ReadWrite"], delegated: [{ resource: "Microsoft Graph", allUsers: false, users: 2, scopes: ["Mail.ReadWrite"] }], application: [] }] };
  const post = (body, token) => appsPost(new Request("https://c.test/api/v1/oauth-apps", { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify(body) }));
  assert.equal((await post({ ...inv, source: "entra:other" }, entraToken)).status, 403);
  const up = await post(inv, entraToken);
  assert.equal(up.status, 200);
  assert.equal((await up.json()).high, 1);
  const rootPw = await issue(pool, "operator", "cov-root", null, "admin", org);
  const got = await (await appsGet(new Request("https://c.test/api/v1/oauth-apps", { headers: { authorization: "Basic " + Buffer.from("cov-root:" + rootPw).toString("base64") } }))).json();
  assert.equal(got[0].apps[0].name, "QuickMail Sync");
  assert.equal((await coverage("coverage-other", now)).estimated, 0);
});
