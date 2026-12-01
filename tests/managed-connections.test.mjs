import test from "node:test";
import assert from "node:assert/strict";
import { sealSecret, openSecret, vaultConfigured, VaultError } from "../lib/credential-vault.mjs";
import { publicHttpsOrigin } from "../lib/safe-url.mjs";

const KEY = "ab".repeat(32);
const env = { COMPLYOS_SECRET_KEY: KEY, GITHUB_OAUTH_CLIENT_ID: "gid", GITHUB_OAUTH_CLIENT_SECRET: "gsecret",
  MICROSOFT_OAUTH_CLIENT_ID: "mid", MICROSOFT_OAUTH_CLIENT_SECRET: "msecret", OKTA_OAUTH_CLIENT_ID: "oid", OKTA_OAUTH_CLIENT_SECRET: "osecret" };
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
    assert.throws(() => publicHttpsOrigin(bad), Error, bad);
});

test("sign-in state is signed, expires and belongs to one administrator", () => {
  const admin = { organization_id: "installation", name: "admin" };
  const state = mc.makeState(admin, "github", { org: "acme" }, env, 1_000);
  assert.deepEqual(mc.readState(state, admin, env, 2_000).s, { org: "acme" });
  assert.throws(() => mc.readState(state, admin, env, 1_000 + 11 * 60000), /expired/);
  assert.throws(() => mc.readState(state, { ...admin, name: "other" }, env, 2_000), /same administrator/);
  assert.throws(() => mc.readState(state, { ...admin, organization_id: "acme" }, env, 2_000), /same administrator/);
  const [body, sig] = state.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url")), o: "acme" })).toString("base64url");
  assert.throws(() => mc.readState(forged + "." + sig, admin, env, 2_000), /not valid/);
  assert.throws(() => mc.readState("garbage", admin, env), /not valid/);
});

test("input is validated before anything is stored", () => {
  assert.deepEqual(mc.validateInput("github", { org: "acme", token: " ghp_abcdefgh " }, "token"), { settings: { org: "acme" }, secrets: { token: "ghp_abcdefgh" } });
  assert.throws(() => mc.validateInput("github", { org: "-bad", token: "x" }, "token"), /Organization name/);
  assert.throws(() => mc.validateInput("github", { org: "acme" }, "token"), /Personal access token/);
  assert.throws(() => mc.validateInput("okta", { url: "http://acme.okta.com", token: "t" }, "token"), /https/);
  assert.throws(() => mc.validateInput("okta", { url: "https://10.1.1.1", token: "t" }, "token"), /public/);
  assert.throws(() => mc.validateInput("workday", { reportUrl: "https://wd.example.com/r" }, "token"), /password or a bearer token/);
  assert.throws(() => mc.validateInput("workday", { reportUrl: "https://wd.example.com/r", password: "pw" }, "token"), /Integration user/);
  assert.deepEqual(mc.validateInput("entra", { tenant: "contoso.onmicrosoft.com" }, "oauth").settings, { tenant: "contoso.onmicrosoft.com" });
  assert.throws(() => mc.validateInput("nope", {}, "token"), /Unknown system/);
});

test("sign-in addresses point at the provider and carry the state", () => {
  const redirect = "https://complyos.example.com/api/v1/connections/oauth/callback";
  const gh = new URL(mc.authorizeUrl("github", { org: "acme" }, "S", redirect, env));
  assert.equal(gh.origin + gh.pathname, "https://github.com/login/oauth/authorize");
  assert.equal(gh.searchParams.get("state"), "S");
  assert.equal(gh.searchParams.get("client_id"), "gid");
  assert.equal(gh.searchParams.get("redirect_uri"), redirect);
  const ms = new URL(mc.authorizeUrl("entra", { tenant: "contoso.onmicrosoft.com" }, "S", redirect, env));
  assert.equal(ms.pathname, "/contoso.onmicrosoft.com/oauth2/v2.0/authorize");
  assert.match(ms.searchParams.get("scope"), /User\.Read\.All/);
  const ok = new URL(mc.authorizeUrl("okta", { url: "https://acme.okta.com" }, "S", redirect, env));
  assert.equal(ok.origin + ok.pathname, "https://acme.okta.com/oauth2/v1/authorize");
  assert.throws(() => mc.authorizeUrl("github", {}, "S", redirect, { COMPLYOS_SECRET_KEY: KEY }), /not set up/);
  assert.equal(mc.oauthAvailable("github", env), true);
  assert.equal(mc.oauthAvailable("github", { ...env, GITHUB_OAUTH_CLIENT_SECRET: "" }), false);
  assert.equal(mc.oauthAvailable("workday", env), false);
});

const reply = (body, status = 200) => async (url, init) => ({ ok: status < 400, status, json: async () => body, calls: [url, init] });

test("a sign-in code becomes a stored grant: the refresh token where there is one", async () => {
  const seen = [];
  const send = async (url, init) => { seen.push([String(url), String(init.body)]); return { ok: true, status: 200, json: async () => ({ access_token: "AT", refresh_token: "RT" }) }; };
  assert.deepEqual(await mc.exchangeCode("entra", { tenant: "t.example" }, "CODE", "https://x/cb", env, send), { refreshToken: "RT" });
  assert.match(seen[0][0], /login\.microsoftonline\.com\/t\.example\/oauth2\/v2\.0\/token/);
  assert.match(seen[0][1], /code=CODE/);
  const gh = async () => ({ ok: true, status: 200, json: async () => ({ access_token: "gho_token" }) });
  assert.deepEqual(await mc.exchangeCode("github", { org: "a" }, "C", "https://x/cb", env, gh), { accessToken: "gho_token" });
  await assert.rejects(mc.exchangeCode("github", { org: "a" }, "C", "https://x/cb", env, reply({ error: "bad_verification_code" }, 200)), /bad_verification_code/);
});

test("the access token comes from the stored credential, refreshing and rotating when needed", async () => {
  assert.deepEqual(await mc.accessToken("github", "token", { org: "a" }, { token: "ghp_pat" }, env), { token: "ghp_pat" });
  assert.deepEqual(await mc.accessToken("github", "oauth", { org: "a" }, { accessToken: "gho_tok" }, env), { token: "gho_tok" });
  const rotating = reply({ access_token: "fresh", refresh_token: "RT2" });
  assert.deepEqual(await mc.accessToken("entra", "oauth", { tenant: "t.example" }, { refreshToken: "RT1" }, env, rotating), { token: "fresh", secret: { refreshToken: "RT2" } });
  const same = reply({ access_token: "fresh", refresh_token: "RT1" });
  assert.deepEqual(await mc.accessToken("okta", "oauth", { url: "https://acme.okta.com" }, { refreshToken: "RT1" }, env, same), { token: "fresh", secret: undefined });
  let form;
  const cc = async (url, init) => { form = String(init.body); return { ok: true, status: 200, json: async () => ({ access_token: "app" }) }; };
  assert.deepEqual(await mc.accessToken("m365", "token", { tenant: "t.example", clientId: "cid-12345" }, { clientSecret: "shh-secret" }, env, cc), { token: "app" });
  assert.match(form, /grant_type=client_credentials/);
  assert.match(form, /scope=https%3A%2F%2Fgraph\.microsoft\.com%2F\.default/);
});

test("error messages never carry the stored credential", () => {
  assert.equal(mc.hide("GitHub refused ghp_supersecret123 today", ["ghp_supersecret123", "short"]), "GitHub refused [hidden] today");
  assert.equal(mc.hide("x".repeat(900), []).length, 400);
});

test("the catalog tells the page what to ask for without exposing any secret", () => {
  const c = mc.catalog(env);
  assert.equal(c.github.oauth, true);
  assert.equal(c.workday.oauth, false);
  assert.equal(c.github.mapping, "GitHub login");
  assert.equal(c.entra.kind, "leaver");
  assert.equal(c["zoho-people"].kind, "hr");
  for (const text of [env.GITHUB_OAUTH_CLIENT_SECRET, env.MICROSOFT_OAUTH_CLIENT_SECRET, env.COMPLYOS_SECRET_KEY]) assert.ok(!JSON.stringify(c).includes(text));
});
