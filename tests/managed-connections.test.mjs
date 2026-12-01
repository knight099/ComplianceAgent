import test from "node:test";
import assert from "node:assert/strict";
import { sealSecret, openSecret, vaultConfigured, VaultError } from "../lib/credential-vault.mjs";
import { publicHttpsOrigin } from "../lib/safe-url.mjs";

const KEY = "ab".repeat(32);
const env = { COMPLYOS_SECRET_KEY: KEY };
process.env.DATABASE_URL ??= "postgres://localhost/unused";
const mc = await import("../lib/managed-connections.mjs");

test("the vault seals and opens a credential, bound to its organization and connection", () => {
  const sealed = sealSecret({ token: "ghp_example" }, "org:1", env);
  assert.ok(!sealed.includes("ghp_example"));
  assert.deepEqual(openSecret(sealed, "org:1", env), { token: "ghp_example" });
  assert.throws(() => openSecret(sealed, "org:2", env), VaultError);
  const tampered = Buffer.from(sealed);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => openSecret(tampered, "org:1", env), VaultError);
  assert.throws(() => openSecret(sealed, "org:1", { COMPLYOS_SECRET_KEY: "cd".repeat(32) }), VaultError);
});

test("the vault refuses to work without a proper key", () => {
  assert.equal(vaultConfigured({}), false);
  assert.equal(vaultConfigured({ COMPLYOS_SECRET_KEY: "short" }), false);
  assert.equal(vaultConfigured(env), true);
  assert.throws(() => sealSecret({ a: 1 }, "x", {}), /COMPLYOS_SECRET_KEY/);
});

test("only public https addresses are allowed", () => {
  assert.equal(publicHttpsOrigin("https://acme.okta.com/"), "https://acme.okta.com");
  for (const bad of ["http://acme.okta.com", "https://localhost", "https://127.0.0.1", "https://10.0.0.5", "https://192.168.1.1", "https://169.254.169.254",
    "https://db.internal", "https://printer.local", "https://u:p@acme.okta.com", "https://intranet", "https://[::1]", "not a url"])
    assert.throws(() => publicHttpsOrigin(bad, "URL", {}), Error, bad);
});

test("input is validated before anything is stored", () => {
  assert.deepEqual(mc.validateInput("github", { org: "acme", token: " ghp_abcdefgh " }, env), { settings: { org: "acme" }, secrets: { token: "ghp_abcdefgh" } });
  assert.throws(() => mc.validateInput("github", { org: "-bad", token: "x" }, env), /Organization name/);
  assert.throws(() => mc.validateInput("github", { org: "acme" }, env), /Token is required/);
  assert.throws(() => mc.validateInput("okta", { url: "http://acme.okta.com", token: "t" }, env), /https/);
  assert.throws(() => mc.validateInput("okta", { url: "https://10.1.1.1", token: "t" }, env), /private address/);
  assert.throws(() => mc.validateInput("workday", { reportUrl: "https://wd.example.com/r", user: "ISU" }, env), /password is required/);
  assert.throws(() => mc.validateInput("zoho-people", { region: "xx", clientId: "a", clientSecret: "b", code: "c" }, env), /Zoho region/);
  assert.throws(() => mc.validateInput("nope", {}, env), /Unknown system/);
  // Databases: host, port, name, user; private hosts only when the server is inside the customer's network.
  const db = { name: "payroll", host: "db.example.com", port: "5432", database: "payroll", user: "complyos", password: "pw-123456" };
  assert.deepEqual(mc.validateInput("postgres", db, env).settings, { name: "payroll", host: "db.example.com", port: "5432", database: "payroll", user: "complyos" });
  assert.throws(() => mc.validateInput("postgres", { ...db, host: "10.0.0.8" }, env), /private address/);
  assert.equal(mc.validateInput("postgres", { ...db, host: "10.0.0.8" }, { ...env, COMPLYOS_PRIVATE_NETWORK: "1" }).settings.host, "10.0.0.8");
  assert.throws(() => mc.validateInput("mysql", { ...db, port: "99999" }, env), /Port/);
  assert.throws(() => mc.validateInput("postgres", { ...db, tls: "none" }, env), /must use encryption/);
  assert.throws(() => mc.validateInput("mysql", { ...db, user: "x' OR 1" }, env), /Read-only user/);
});

test("every system explains where to create the credential and what is read", () => {
  const c = mc.catalog(env);
  for (const [id, s] of Object.entries(c.systems)) {
    assert.ok(s.reads, id + " says what it reads");
    assert.ok(s.steps?.length || s.login, id + " has setup steps");
    assert.ok(s.secrets.length, id + " asks for a credential");
  }
  assert.equal(c.systems.github.mapping, "GitHub login");
  assert.equal(c.systems.postgres.kind, "database");
  assert.equal(c.privateNetwork, false);
  assert.ok(!JSON.stringify(c).includes(KEY));
  assert.deepEqual(mc.catalog({ COMPLYOS_EGRESS_IPS: "203.0.113.10, 203.0.113.11" }).egress, ["203.0.113.10", "203.0.113.11"]);
});

const reply = (body, status = 200) => async () => ({ ok: status < 400, status, json: async () => body });

test("Zoho's short-lived code is exchanged once; only the long-lived grant is kept", async () => {
  let call;
  const send = async (url, init) => { call = [String(url), String(init.body)]; return { ok: true, status: 200, json: async () => ({ refresh_token: "RT", access_token: "AT" }) }; };
  const out = await mc.prepareSecret("zoho-people", { region: "in" }, { clientId: "cid", clientSecret: "cs", code: "1000.abc" }, send);
  assert.deepEqual(out, { clientId: "cid", clientSecret: "cs", refreshToken: "RT" });
  assert.equal(call[0], "https://accounts.zoho.in/oauth/v2/token");
  assert.match(call[1], /grant_type=authorization_code&code=1000\.abc/);
  await assert.rejects(mc.prepareSecret("zoho-people", { region: "in" }, { clientId: "c", clientSecret: "s", code: "old" }, reply({ error: "invalid_code" }, 200)), /10 minutes/);
  assert.deepEqual(await mc.prepareSecret("github", {}, { token: "t" }), { token: "t" });
});

test("Microsoft app credentials: client credentials, with a plain reason when they are wrong", async () => {
  let form;
  const cc = async (url, init) => { form = String(init.body); return { ok: true, status: 200, json: async () => ({ access_token: "app" }) }; };
  assert.equal(await mc.accessToken("m365", { tenant: "t.example", clientId: "cid-12345" }, { clientSecret: "shh-secret" }, cc), "app");
  assert.match(form, /grant_type=client_credentials/);
  assert.match(form, /scope=https%3A%2F%2Fgraph\.microsoft\.com%2F\.default/);
  await assert.rejects(mc.accessToken("entra", { tenant: "t", clientId: "c" }, { clientSecret: "x" }, reply({ error: "invalid_client", error_description: "AADSTS7000215: Invalid client secret" }, 401)), /client secret is wrong or expired/);
  assert.equal(await mc.accessToken("github", {}, { token: "ghp_pat" }), "ghp_pat");
});

test("host names are resolved and refused when they point inside a network", async () => {
  const { assertReachableHost, privateAddress } = await import("../lib/safe-url.mjs");
  const dns = (ip) => async () => [{ address: ip, family: ip.includes(":") ? 6 : 4 }];
  assert.equal(await assertReachableHost("db.example.com", "Host", {}, dns("203.0.114.5")), "db.example.com");
  await assert.rejects(assertReachableHost("localtest.me", "Host", {}, dns("127.0.0.1")), /private address/);
  await assert.rejects(assertReachableHost("internal-api.corp.example", "Host", {}, dns("10.2.3.4")), /use a relay/);
  await assert.rejects(assertReachableHost("v6.example", "Host", {}, dns("fd00::1")), /private address/);
  assert.equal(await assertReachableHost("internal-api.corp.example", "Host", { COMPLYOS_PRIVATE_NETWORK: "1" }, dns("10.2.3.4")), "internal-api.corp.example");
  for (const ip of ["198.18.0.1", "100.64.0.1", "224.0.0.1", "::ffff:127.0.0.1", "fe80::1"]) assert.ok(privateAddress(ip), ip);
  assert.equal(privateAddress("8.8.8.8"), false);
});

test("error messages never carry the stored credential", () => {
  assert.equal(mc.hide("GitHub refused ghp_supersecret123 today", ["ghp_supersecret123", "short"]), "GitHub refused [hidden] today");
  assert.equal(mc.hide("x".repeat(900), []).length, 400);
});

