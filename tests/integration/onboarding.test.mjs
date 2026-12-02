import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { database, migrate, scopedQuery } from "../../lib/store.mjs";
import { issue } from "../../lib/identities.mjs";

test("customer onboarding: laptops enroll themselves, direct database connection, relay package", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  process.env.AUTH_MODE = "named";
  process.env.COMPLYOS_SECRET_KEY = "cd".repeat(32);
  process.env.COMPLYOS_PRIVATE_NETWORK = "1"; // this test database is on localhost
  process.env.PUBLIC_URL = "https://acme.complyos.example";
  const pool = database();
  t.after(() => pool.end());
  await migrate();
  const org = "onboard-org";
  await pool.query("INSERT INTO organizations VALUES ($1) ON CONFLICT DO NOTHING", [org]);
  const pw = await issue(pool, "operator", "it-admin", null, "admin", org);
  const auth = { authorization: "Basic " + Buffer.from("it-admin:" + pw).toString("base64"), "content-type": "application/json" };
  const post = (handler, body, headers = auth) => handler(new Request("https://acme.complyos.example/x", { method: "POST", headers, body: JSON.stringify(body) }));

  // 1. The admin creates a deployment; the installer carries the token.
  const agents = await import("../../app/api/v1/agents/route.js");
  const created = await post(agents.POST, { op: "create", label: "All laptops", platform: "both", days: 30, maxDevices: 2 });
  assert.equal(created.status, 201);
  const { id: deployment, files } = await created.json();
  assert.deepEqual(files.map((f) => f.name), ["complyos-windows.ps1", "complyos-macos.sh"]);
  const token = /\$Token = '([^']+)'/.exec(files[0].content)[1];
  assert.ok(files[1].content.includes(`TOKEN='${token}'`));
  const stored = await scopedQuery("assessment", org, "SELECT token_hash FROM fleet_tokens WHERE organization_id=$1", [org]);
  assert.ok(!JSON.stringify(stored.rows).includes(token), "only the hash is stored");

  // 2. Two laptops enroll themselves (no session); the third is over the limit.
  const { POST: enroll } = await import("../../app/api/device/enroll/route.js");
  const plain = { "content-type": "application/json" };
  const a = await (await post(enroll, { token, hostname: "ASHA-LAPTOP" }, plain)).json();
  assert.match(a.device, /^ASHA-LAPTOP-[0-9a-f]{6}$/);
  assert.equal(a.url, "https://acme.complyos.example/api/device");
  const b = await post(enroll, { token, hostname: "Ravi's MacBook Pro.local" }, plain);
  assert.match((await b.json()).device, /^Ravi-s-MacBook-Pro-[0-9a-f]{6}$/);
  assert.equal((await post(enroll, { token, hostname: "third" }, plain)).status, 401, "limit of 2 laptops reached");
  assert.equal((await post(enroll, { token: "cfd_" + "B".repeat(32), hostname: "x" }, plain)).status, 401);

  // 3. The laptop's hourly report is accepted with the key it received.
  const { POST: upload } = await import("../../app/api/device/route.js");
  const payload = Buffer.from(JSON.stringify({ source: a.device, mode: "Imported", status: "Observed", collector: "windows-posture/2", observed: new Date().toISOString(),
    facts: [{ signal: "bitlocker-os-volume", protection: "Protected" }] }));
  const bundle = { device: a.device, payload: payload.toString("base64"), mac: createHmac("sha256", Buffer.from(a.key, "hex")).update(payload).digest("hex") };
  assert.equal((await post(upload, bundle, plain)).status, 200);
  const list = await (await agents.GET(new Request("https://x/x", { headers: auth }))).json();
  assert.equal(list.deployments[0].enrolled, 2);

  // 4. Stopping the deployment blocks new laptops; enrolled ones keep reporting.
  await post(agents.POST, { op: "revoke", id: deployment });
  await scopedQuery("assessment", org, "UPDATE fleet_tokens SET max_devices = NULL WHERE organization_id=$1", [org]);
  assert.equal((await post(enroll, { token, hostname: "late" }, plain)).status, 401);
  assert.equal((await post(upload, bundle, plain)).status, 200);

  // 5. A database connected directly by host, port, name, user and password runs its first check at once.
  const u = new URL(process.env.COMPLYOS_TEST_DATABASE_URL);
  await pool.query(`DROP SCHEMA IF EXISTS onboard CASCADE; CREATE SCHEMA onboard; CREATE TABLE onboard.staff(id int, pan_no text, email text);
    INSERT INTO onboard.staff SELECT g, 'ABCPE' || lpad(g::text, 4, '0') || 'F', 'p' || g || '@mail.example' FROM generate_series(1, 20) g;`);
  const connections = await import("../../app/api/v1/connections/route.js");
  const res = await post(connections.POST, { op: "create", provider: "postgres", fields: {
    name: "payroll", host: u.hostname, port: u.port, database: u.pathname.slice(1), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), tls: "any", schemas: "onboard" } });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  // The test server has no TLS, so the first check fails honestly and says why; the credential is not in the message.
  assert.equal(body.firstRun.ok, false);
  assert.doesNotMatch(body.firstRun.error, new RegExp(decodeURIComponent(u.password)));
  // Inside the customer's network without TLS, the same database is classified at once.
  const ok = await (await post(connections.POST, { op: "create", provider: "postgres", fields: {
    name: "payroll", host: u.hostname, port: u.port, database: u.pathname.slice(1), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), tls: "none", schemas: "onboard" } })).json();
  assert.equal(ok.firstRun.ok, true, JSON.stringify(ok.firstRun));
  const { rows: [cls] } = await scopedQuery("assessment", org, "SELECT report FROM data_classifications WHERE organization_id=$1 AND source='payroll'", [org]);
  assert.equal(cls.report.entries.find((e) => e.location === "onboard.staff").level, "restricted");
  assert.ok(!JSON.stringify(cls.report).includes("ABCPE0001F"), "values stay in the check");
  const listing = await (await connections.GET(new Request("https://x/x", { headers: auth }))).json();
  assert.equal(listing.connections.length, 1, "reconnecting replaced the earlier connection");
  assert.equal(listing.connections[0].status, "ok");
  assert.ok(!JSON.stringify(listing).includes(decodeURIComponent(u.password)), "the password is never returned");
  const { rows: [raw] } = await scopedQuery("assessment", org, "SELECT secret FROM managed_connections WHERE organization_id=$1", [org]);
  assert.ok(!raw.secret.toString("latin1").includes(decodeURIComponent(u.password)), "stored encrypted");

  // 6. For a database ComplyOS cannot reach: a relay package pre-filled for it, without the password.
  const relay = await import("../../app/api/v1/agents/relay/route.js");
  const pkg = await post(relay.POST, { engine: "mysql", name: "hr-db", host: "10.0.4.12", port: "3306", database: "hr", user: "complyos" });
  assert.equal(pkg.status, 200);
  assert.match(pkg.headers.get("content-disposition"), /complyos-relay-mysql-hr-db\.tar\.gz/);
  const { execFileSync } = await import("node:child_process");
  const tgz = Buffer.from(await pkg.arrayBuffer());
  const names = execFileSync("tar", ["-tzf", "-"], { input: tgz }).toString().split("\n");
  for (const f of ["complyos-relay/Dockerfile", "complyos-relay/compose.yaml", "complyos-relay/relay.env", "complyos-relay/relay/scheduled.mjs", "complyos-relay/connectors/mysql/classify.mjs"])
    assert.ok(names.includes(f), f);
  const envFile = execFileSync("tar", ["-xzOf", "-", "complyos-relay/relay.env"], { input: tgz }).toString();
  assert.match(envFile, /^CONTROL_URL=https:\/\/acme\.complyos\.example$/m);
  assert.match(envFile, /^RELAY_TOKEN=\S{20,}$/m);
  assert.match(envFile, /^SOURCE=mysql:hr-db$/m);
  assert.match(envFile, /^DB_HOST=10\.0\.4\.12$/m);
  assert.match(envFile, /^DB_PASSWORD=$/m, "the password is left for the customer");
  const pkgJson = JSON.parse(execFileSync("tar", ["-xzOf", "-", "complyos-relay/package.json"], { input: tgz }).toString());
  assert.deepEqual(Object.keys(pkgJson.dependencies).sort(), ["csv-parse", "mssql", "mysql2", "pg"]);
  await pool.query("DROP SCHEMA onboard CASCADE");
});
