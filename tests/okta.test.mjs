import test from "node:test";
import assert from "node:assert/strict";
import { auditOktaLeavers, oktaOrigin, suspendOktaUser } from "../connectors/okta/index.mjs";
import { executeRemoval } from "../connectors/remove-access.mjs";
import { validateLeaverReport } from "../lib/leaver-access-contract.mjs";

const ORG = "https://acme.okta.com";
const TOKEN = "00abcdefghijklmnopqrstuvwxyz0123456789AB";

// Stateful simulated Okta: users, groups, app links, suspend, sessions; paged with Link headers.
function okta() {
  const users = [
    { id: "u1", status: "ACTIVE", profile: { login: "asha@acme.com", employeeNumber: "E1" } },
    { id: "u2", status: "SUSPENDED", profile: { login: "ravi@acme.com", employeeNumber: "E2" } },
    { id: "u3", status: "DEPROVISIONED", profile: { login: "meera@acme.com", employeeNumber: "E3" } },
    { id: "u4", status: "LOCKED_OUT", profile: { login: "kiran@acme.com", employeeNumber: "E4" } },
    { id: "u5", status: "ACTIVE", profile: { login: "dev@acme.com", employeeNumber: "E5" } },
  ];
  const calls = [];
  const cleared = [];
  const json = (body, status = 200, link) => ({ ok: status < 300, status, headers: new Headers(link ? { link } : {}), json: async () => body });
  const send = async (url, init = {}) => {
    calls.push((init.method ?? "GET") + " " + url.pathname + url.search);
    assert.equal(init.headers.Authorization, "SSWS " + TOKEN);
    const p = url.pathname;
    if (p === "/api/v1/users" && (init.method ?? "GET") === "GET") {
      assert.equal(url.searchParams.get("search"), "profile.employeeNumber pr");
      const after = Number(url.searchParams.get("after") ?? 0);
      const page = users.slice(after, after + 3);
      return json(page, 200, after + 3 < users.length ? `<${ORG}/api/v1/users?limit=200&search=profile.employeeNumber%20pr&after=${after + 3}>; rel="next"` : undefined);
    }
    let m;
    if ((m = /^\/api\/v1\/users\/([^/]+)\/groups$/.exec(p))) return json(m[1] === "u1" ? [{ id: "g0", type: "BUILT_IN", profile: { name: "Everyone" } }, { id: "g1", type: "OKTA_GROUP", profile: { name: "Payroll Admins" } }] : []);
    if ((m = /^\/api\/v1\/users\/([^/]+)\/appLinks$/.exec(p))) return json(m[1] === "u1" ? [{ label: "Salesforce" }, { label: "AWS SSO" }] : []);
    if ((m = /^\/api\/v1\/users\/([^/]+)\/lifecycle\/suspend$/.exec(p))) {
      const u = users.find((x) => x.id === m[1]);
      u.status = "SUSPENDED";
      return json({});
    }
    if ((m = /^\/api\/v1\/users\/([^/]+)\/sessions$/.exec(p))) {
      cleared.push(m[1]);
      return { ok: true, status: 204, headers: new Headers(), json: async () => ({}) };
    }
    if ((m = /^\/api\/v1\/users\/([^/]+)$/.exec(p))) {
      const key = decodeURIComponent(m[1]);
      const u = users.find((x) => x.id === key || x.profile.login === key);
      return u ? json(u) : json({}, 404);
    }
    return json({}, 404);
  };
  return { send, calls, cleared, users };
}

const scope = { hrObserved: new Date().toISOString(), employees: ["E1", "E2", "E3", "E4", "E9"].map((id) => ({ id, status: "terminated" })).concat([{ id: "E5", status: "active" }]) };

test("Okta: leavers who can still sign in, with groups and apps; suspend and clear sessions; re-check", async () => {
  const o = okta();
  const report = validateLeaverReport(await auditOktaLeavers(scope, { url: ORG, token: TOKEN }, o.send));
  const by = Object.fromEntries(report.results.map((r) => [r.employeeId, r]));
  assert.equal(report.source, "okta:acme.okta.com");
  assert.deepEqual(report.coverage, { users: true, assignments: true });
  assert.deepEqual(by.E1.paths, ["Okta user is ACTIVE and can sign in", "Group Payroll Admins", "App Salesforce", "App AWS SSO"]);
  assert.equal(by.E2.decision, "NO_ACCESS");
  assert.equal(by.E3.decision, "NO_ACCESS", "deprovisioned users are found through search, not missed");
  assert.equal(by.E4.decision, "ACCESS_RETAINED", "a locked-out user can still unlock and sign in");
  assert.equal(by.E9.decision, "UNKNOWN");
  assert.ok(!by.E5);
  assert.ok(o.calls.some((c) => c.includes("after=3")), "paged with the Link header");

  const detail = await executeRemoval({ action: "okta.suspend_user", account: "asha@acme.com" }, { token: TOKEN, oktaUrl: ORG }, { send: o.send });
  assert.equal(detail, "suspended the user; cleared sessions and OAuth tokens");
  assert.deepEqual(o.cleared, ["u1"]);
  assert.match(await suspendOktaUser({ account: "asha@acme.com" }, { url: ORG, token: TOKEN }, o.send), /already suspended/);
  assert.equal(await suspendOktaUser({ account: "nobody@acme.com" }, { url: ORG, token: TOKEN }, o.send), "user no longer exists");
  const again = await auditOktaLeavers(scope, { url: ORG, token: TOKEN }, o.send);
  assert.equal(again.results.find((r) => r.employeeId === "E1").decision, "NO_ACCESS");
  assert.equal(o.users.find((u) => u.id === "u1").status, "SUSPENDED", "suspended, not deleted");
});

test("Okta: unreadable users are unknown; addresses and continuations are checked", async () => {
  const fail = async () => ({ ok: false, status: 403, headers: new Headers(), json: async () => ({}) });
  const r = await auditOktaLeavers(scope, { url: ORG, token: TOKEN }, fail);
  assert.ok(r.results.every((x) => x.decision === "UNKNOWN"));
  assert.throws(() => oktaOrigin("http://acme.okta.com"), /https/);
  assert.throws(() => oktaOrigin("https://acme.okta.com/api"), /https/);
  const evil = async () => ({ ok: true, status: 200, headers: new Headers({ link: '<https://evil.example/api/v1/users>; rel="next"' }), json: async () => [] });
  const e = await auditOktaLeavers(scope, { url: ORG, token: TOKEN }, evil);
  assert.match(e.errors[0], /continuation/);
});
