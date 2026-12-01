import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { database, migrate } from "../../lib/store.mjs";
import { testKeys, samlResponse } from "../helpers/test-idp.mjs";

const base = "https://complyos.test";
const entityId = base + "/api/saml/metadata";
const acs = base + "/api/saml/acs";
const form = (fields) => new Request(acs, { method: "POST", body: new URLSearchParams(fields) });

test("SAML sign-in, SCIM provisioning and deprovisioning", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  const pool = database();
  t.after(() => pool.end());
  await migrate();
  await pool.query("INSERT INTO organizations VALUES ('sso-org') ON CONFLICT DO NOTHING");
  const idp = testKeys();
  const other = testKeys();
  const dir = mkdtempSync(join(tmpdir(), "saml-"));
  const samlFile = (extra) => writeFileSync(join(dir, "saml.json"), JSON.stringify({ organization: "sso-org", entryPoint: "https://idp.test/sso", idpCert: idp.cert, idpIssuer: "https://idp.test", ...extra }));
  samlFile({ allowIdpInitiated: true });
  Object.assign(process.env, { AUTH_MODE: "saml", SAML_CONFIG_FILE: join(dir, "saml.json"), PUBLIC_URL: base });

  const { POST: acsPost } = await import("../../app/api/saml/acs/route.js");
  const { GET: metadata } = await import("../../app/api/saml/metadata/route.js");
  const { GET: login } = await import("../../app/api/saml/login/route.js");
  const { POST: scimCreate, GET: scimList } = await import("../../app/scim/v2/Users/route.js");
  const { PATCH: scimPatch, DELETE: scimDelete } = await import("../../app/scim/v2/Users/[id]/route.js");
  const { requireOperator } = await import("../../lib/auth.mjs");
  const { createScimToken } = await import("../../lib/scim.mjs");

  assert.match(await (await metadata()).text(), new RegExp(acs.replace(/[/.]/g, "\\$&")));
  const redirect = await login(new Request(base + "/api/saml/login?return=/audit"));
  assert.equal(redirect.status, 302);
  assert.match(redirect.headers.get("location"), /^https:\/\/idp\.test\/sso\?SAMLRequest=.*RelayState=%2Faudit/);

  // SCIM: the identity provider creates Priya as an approving analyst.
  const token = await createScimToken({ name: "root", organization_id: "sso-org" }, "okta");
  const scim = (method, path, body) => new Request(base + "/scim/v2/Users" + path, {
    method, headers: { authorization: "Bearer " + token, "content-type": "application/scim+json" }, body: body ? JSON.stringify(body) : undefined });
  assert.equal((await scimList(new Request(base + "/scim/v2/Users", { headers: { authorization: "Bearer scim_" + "x".repeat(43) } }))).status, 401);
  const created = await (await scimCreate(scim("POST", "", { schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"], userName: "priya@corp.test",
    name: { givenName: "Priya", familyName: "Shah" }, active: true, roles: [{ value: "analyst" }, { value: "approver" }] }))).json();
  assert.equal(created.userName, "priya@corp.test");
  assert.deepEqual(created.roles.map((r) => r.value), ["analyst", "approver"]);
  assert.equal((await scimCreate(scim("POST", "", { userName: "priya@corp.test" }))).status, 409);
  const found = await (await scimList(new Request(base + '/scim/v2/Users?filter=userName%20eq%20%22PRIYA%40corp.test%22', { headers: { authorization: "Bearer " + token } }))).json();
  assert.equal(found.totalResults, 1);

  // Sign-in started at the identity provider (no request from ComplyOS) is refused unless enabled.
  samlFile({});
  assert.equal((await acsPost(form({ SAMLResponse: samlResponse({ ...idp, user: "priya@corp.test", audience: entityId, acs }), RelayState: "/audit" }))).status, 401);
  samlFile({ allowIdpInitiated: true });

  // SAML: a correctly signed assertion creates a session with the SCIM-provided role.
  const ok = await acsPost(form({ SAMLResponse: samlResponse({ ...idp, user: "priya@corp.test", audience: entityId, acs }), RelayState: "/audit" }));
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get("location"), "/audit");
  const cookie = ok.headers.get("set-cookie").split(";")[0];
  assert.match(ok.headers.get("set-cookie"), /HttpOnly; SameSite=Lax; Max-Age=28800; Secure/);
  const me = await requireOperator(new Request(base + "/api/v1/audit", { headers: { cookie } }));
  assert.deepEqual([me.name, me.role, me.can_approve, me.via], ["priya@corp.test", "analyst", true, "session"]);
  const csrf = await requireOperator(new Request(base + "/api/v1/audit", { method: "POST", headers: { cookie, origin: "https://evil.test", host: "complyos.test" } }));
  assert.equal(csrf.status, 403, "cookie-authenticated changes from another site are refused");

  // Rejections: wrong signer, wrong audience, expired, replayed, unknown user, unsafe return path.
  const reject = async (fields) => (await acsPost(form(fields))).status;
  assert.equal(await reject({ SAMLResponse: samlResponse({ ...other, user: "priya@corp.test", audience: entityId, acs }) }), 401);
  assert.equal(await reject({ SAMLResponse: samlResponse({ ...idp, user: "priya@corp.test", audience: "https://other.test", acs }) }), 401);
  assert.equal(await reject({ SAMLResponse: samlResponse({ ...idp, user: "priya@corp.test", audience: entityId, acs, notOnOrAfterMs: -600000 }) }), 401);
  const once = samlResponse({ ...idp, user: "priya@corp.test", audience: entityId, acs });
  assert.equal(await reject({ SAMLResponse: once }), 303);
  assert.equal(await reject({ SAMLResponse: once }), 401, "a replayed assertion is refused");
  assert.equal(await reject({ SAMLResponse: samlResponse({ ...idp, user: "stranger@corp.test", audience: entityId, acs }) }), 403);
  const evil = await acsPost(form({ SAMLResponse: samlResponse({ ...idp, user: "priya@corp.test", audience: entityId, acs }), RelayState: "//evil.test/x" }));
  assert.equal(evil.headers.get("location"), "/", "only local return paths are followed");

  // Entra-style PATCH: deactivate with a string boolean. Existing sessions stop working at once.
  const off = await scimPatch(scim("PATCH", "/" + created.id, { schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
    Operations: [{ op: "Replace", path: "active", value: "False" }] }), { params: Promise.resolve({ id: created.id }) });
  assert.equal((await off.json()).active, false);
  assert.equal((await requireOperator(new Request(base + "/api/v1/audit", { headers: { cookie } }))).status, 401);
  assert.equal(await reject({ SAMLResponse: samlResponse({ ...idp, user: "priya@corp.test", audience: entityId, acs }) }), 403, "a deactivated user cannot sign in");

  // Okta-style PATCH reactivates and changes the role; DELETE deprovisions.
  const on = await (await scimPatch(scim("PATCH", "/" + created.id, { schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
    Operations: [{ op: "replace", value: { active: true, roles: [{ value: "reviewer" }] } }] }), { params: Promise.resolve({ id: created.id }) })).json();
  assert.deepEqual([on.active, on.roles.map((r) => r.value)], [true, ["reviewer"]]);
  assert.equal((await scimDelete(scim("DELETE", "/" + created.id), { params: Promise.resolve({ id: created.id }) })).status, 204);
  const events = await pool.query("SELECT action FROM admin_events WHERE organization_id='sso-org' ORDER BY id");
  assert.deepEqual(events.rows.map((r) => r.action), ["scim_create_user", "scim_deactivate_user", "scim_update_user", "scim_deactivate_user"]);

  // Just-in-time creation when configured.
  samlFile({ allowIdpInitiated: true, jitRole: "reviewer" });
  assert.equal(await reject({ SAMLResponse: samlResponse({ ...idp, user: "newhire@corp.test", audience: entityId, acs }) }), 303);
  for (const k of ["AUTH_MODE", "SAML_CONFIG_FILE", "PUBLIC_URL"]) delete process.env[k];
});
