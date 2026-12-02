import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectEndpointCentral, encryptionState, validateInventory } from "../connectors/manageengine/index.mjs";
import { collectZohoPeople, employment } from "../connectors/zoho-people/index.mjs";
import { zohoAccessToken } from "../connectors/zoho/oauth.mjs";
import { readHrInput } from "../connectors/hr/input.mjs";
import { assess } from "../relay/offboarding.mjs";

function server(handler) {
  return new Promise((resolve) => {
    const s = createServer(async (req, res) => {
      let body = "";
      for await (const c of req) body += c;
      const out = handler(req, body);
      res.writeHead(out.status ?? 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out.body));
    });
    s.listen(0, "127.0.0.1", () => resolve({ s, url: `http://127.0.0.1:${s.address().port}` }));
  });
}

// Simulated Zoho accounts server: exchanges the refresh token, refuses anything else.
async function accounts() {
  const seen = [];
  const a = await server((req, body) => {
    const p = new URLSearchParams(body);
    seen.push(Object.fromEntries(p));
    if (req.url === "/oauth/v2/token" && p.get("grant_type") === "refresh_token" && p.get("refresh_token") === "R1" && p.get("client_secret") === "S1")
      return { body: { access_token: "AT-fresh", expires_in: 3600 } };
    return { status: 400, body: { error: "invalid_code" } };
  });
  return { ...a, seen };
}

test("Zoho OAuth exchanges a refresh token and never reports the secret", async (t) => {
  const a = await accounts();
  t.after(() => a.s.close());
  assert.equal(await zohoAccessToken({ refreshToken: "R1", clientId: "C", clientSecret: "S1", accounts: a.url }), "AT-fresh");
  await assert.rejects(zohoAccessToken({ refreshToken: "bad", clientId: "C", clientSecret: "S1", accounts: a.url }), (e) => /invalid_code/.test(e.message) && !e.message.includes("S1"));
  await assert.rejects(zohoAccessToken({ refreshToken: "R1", clientId: "C", clientSecret: "S1", accounts: "http://accounts.zoho.com" }), /https/);
  await assert.rejects(zohoAccessToken({}), /refresh token/);
});

test("ManageEngine Endpoint Central: inventory, encryption and last contact across pages", async (t) => {
  const computers = Array.from({ length: 150 }, (_, i) => ({
    resource_name: "LAP-" + String(i).padStart(3, "0"), os_name: i % 2 ? "macOS 15" : "Windows 11",
    agent_last_contact_time: Date.parse("2026-11-30T10:00:00Z") - i * 3600e3, owner_email_id: "ignored@example.com",
  }));
  const states = ["Fully Encrypted", "Fully Decrypted", "Encryption in Progress", "Protection Off", "weird"];
  const auth = [];
  const me = await server((req) => {
    auth.push(req.headers.authorization);
    const u = new URL(req.url, "http://x");
    const page = Number(u.searchParams.get("page")), limit = Number(u.searchParams.get("pagelimit"));
    const list = u.pathname === "/api/1.4/som/computers" ? computers
      : u.pathname === "/api/1.4/bitlocker/computers" ? computers.map((c, i) => ({ resource_name: c.resource_name, encryption_status: states[i % 5] })) : null;
    if (!list) return { status: 404, body: {} };
    const items = list.slice((page - 1) * limit, page * limit);
    return { body: { message_response: { total: list.length, [u.pathname.includes("bitlocker") ? "bitlocker_computers" : "computers"]: items } } };
  });
  t.after(() => me.s.close());
  const r = validateInventory(await collectEndpointCentral({ url: me.url, apiKey: "on-prem-key", source: "manageengine:it" }));
  assert.equal(r.devices.length, 150);
  assert.ok(auth.every((a) => a === "on-prem-key"));
  assert.deepEqual(r.devices.slice(0, 5).map((d) => d.encryption), ["Encrypted", "Unencrypted", "InProgress", "Unencrypted", "Unknown"]);
  assert.equal(r.devices[0].lastSeen, "2026-11-30T10:00:00.000Z");
  assert.equal(r.coverage.complete, true);

  // Cloud edition: Zoho OAuth token; encryption endpoint missing means Unknown, not Encrypted.
  const a = await accounts();
  t.after(() => a.s.close());
  auth.length = 0;
  const cloud = await collectEndpointCentral({ url: me.url, source: "manageengine:it", encryptionPath: "/missing", refreshToken: "R1", clientId: "C", clientSecret: "S1", accounts: a.url });
  assert.ok(auth.every((x) => x === "Zoho-oauthtoken AT-fresh"));
  assert.ok(cloud.devices.every((d) => d.encryption === "Unknown"));
  assert.equal(cloud.coverage.complete, false);
  assert.match(cloud.errors[0], /Encryption status could not be read/);
  await assert.rejects(collectEndpointCentral({ url: "http://me.example.com", apiKey: "k" }), /https/);
});

test("encryption states and inventory validation", () => {
  assert.equal(encryptionState("FULLY_ENCRYPTED"), "Encrypted");
  assert.equal(encryptionState("Not Encrypted"), "Unencrypted");
  assert.equal(encryptionState("Decryption in progress"), "InProgress");
  assert.equal(encryptionState(undefined), "Unknown");
  const ok = { format: "complyos.endpoint-inventory/v1", system: "manageengine", source: "me", observedAt: new Date().toISOString(), errors: [], devices: [{ name: "LAP-1", encryption: "Encrypted", lastSeen: null }] };
  assert.ok(validateInventory(ok));
  assert.throws(() => validateInventory({ ...ok, devices: [{ name: "x';drop", encryption: "Encrypted", lastSeen: null }] }), /device name/);
  assert.throws(() => validateInventory({ ...ok, devices: [{ name: "LAP-1", encryption: "Maybe", lastSeen: null }] }), /encryption/);
});

function zohoPeople(records, seen = []) {
  return server((req) => {
    seen.push(req.headers.authorization);
    const u = new URL(req.url, "http://x");
    if (u.pathname !== "/people/api/forms/employee/getRecords") return { status: 404, body: {} };
    const start = Number(u.searchParams.get("sIndex")), limit = Number(u.searchParams.get("limit"));
    const page = records.slice(start - 1, start - 1 + limit);
    if (!page.length) return { body: { response: { status: 1, errors: { code: 7024, message: "No records found" } } } };
    return { body: { response: { status: 0, result: page.map((r, i) => ({ ["40000" + (start + i)]: [r] })) } } };
  });
}

test("Zoho People: IDs, statuses and designation only; leavers drive the leaver checks", async (t) => {
  const records = Array.from({ length: 230 }, (_, i) => ({
    EmployeeID: "E" + i, Employeestatus: i % 10 === 0 ? "Resigned" : i % 7 === 0 ? "Terminated" : "Active",
    Designation: i % 3 ? "Engineer" : "Payroll", FirstName: "Secret", EmailID: "person" + i + "@example.com", Mobile: "9876543210",
  }));
  const a = await accounts();
  const seen = [];
  const zp = await zohoPeople(records, seen);
  t.after(() => { a.s.close(); zp.s.close(); });
  const feed = await collectZohoPeople({ refreshToken: "R1", clientId: "C", clientSecret: "S1", accounts: a.url, people: zp.url, source: "payroll" });
  assert.equal(feed.employees.length, 230);
  assert.ok(seen.every((x) => x === "Zoho-oauthtoken AT-fresh"));
  const text = JSON.stringify(feed);
  for (const pii of ["Secret", "example.com", "9876543210"]) assert.ok(!text.includes(pii), "dropped " + pii);
  const leavers = feed.employees.filter((e) => e.status === "terminated").length;
  assert.equal(leavers, records.filter((r) => r.Employeestatus !== "Active").length);

  // Through the same HR input every relay command uses, into the PostgreSQL leaver check.
  const dir = mkdtempSync(join(tmpdir(), "zoho-"));
  writeFileSync(join(dir, "scope.json"), JSON.stringify({ source: "payroll", resources: [{ schema: "public", table: "salaries", privilege: "SELECT" }] }));
  const env = { ...process.env };
  t.after(() => { process.env = env; });
  Object.assign(process.env, { ZOHO_REFRESH_TOKEN: "R1", ZOHO_CLIENT_ID: "C", ZOHO_CLIENT_SECRET: "S1", ZOHO_ACCOUNTS_URL: a.url, ZOHO_PEOPLE_URL: zp.url });
  const scope = await readHrInput("zoho-people", join(dir, "scope.json"));
  assert.equal(scope.source, "payroll");
  assert.equal(scope.employees.length, 230);
  assert.ok(Date.parse(scope.hrObserved) <= Date.now());
  const report = await assess(scope, async () => ({ rows: [] }), new Date()).catch((e) => e);
  assert.ok(!(report instanceof Error) || !/Invalid or duplicate employee/.test(report.message), "feed accepted by the leaver check");
});

test("Zoho People refuses unmapped statuses instead of dropping people", async (t) => {
  const zp = await zohoPeople([{ EmployeeID: "E1", Employeestatus: "Active" }, { EmployeeID: "E2", Employeestatus: "Sabbatical" }]);
  t.after(() => zp.s.close());
  await assert.rejects(collectZohoPeople({ accessToken: "T", people: zp.url, source: "hr" }), /"Sabbatical" \(1\)/);
  const ok = await collectZohoPeople({ accessToken: "T", people: zp.url, source: "hr", activeStatuses: ["active", "sabbatical"] });
  assert.deepEqual(ok.employees.map((e) => e.status), ["active", "active"]);
  assert.equal(employment("ABSCONDED"), "terminated");
});
