// Okta leaver check and removal. Read-only check: users with the HR employee ID (profile
// attribute, employeeNumber by default), their status, groups and assigned apps. A user who can
// still sign in (any status but SUSPENDED, DEPROVISIONED or STAGED) is retained access.
// Removal suspends the user (reversible with unsuspend) and clears their sessions; nothing is deleted.
// Token: an Okta API token (SSWS) or an OAuth access token with okta.users.read (okta.users.manage
// for the executor), kept as a secret reference on the relay.
import { format, summarize } from "../../lib/leaver-access-contract.mjs";

const NO_SIGN_IN = new Set(["SUSPENDED", "DEPROVISIONED", "STAGED"]);

export function oktaOrigin(url) {
  const u = new URL(url);
  const local = ["127.0.0.1", "localhost"].includes(u.hostname);
  if (u.username || u.password || u.search || u.pathname !== "/" || !(u.protocol === "https:" || (local && u.protocol === "http:")))
    throw Error("Set OKTA_ORG_URL to https://<your org>.okta.com");
  return u.origin;
}

const auth = (token) => (token.startsWith("Bearer ") ? token : /^[\w-]{20,}$/.test(token) && !token.includes(".") ? "SSWS " + token : "Bearer " + token);

async function readAll(origin, path, token, send) {
  const out = [];
  let url = new URL(origin + path);
  const seen = new Set();
  while (url) {
    if (url.origin !== origin || seen.has(url.href)) throw Error("Invalid Okta continuation");
    seen.add(url.href);
    const res = await send(url, { headers: { Authorization: auth(token), Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(30000) });
    if (res.status === 429) throw Error("Okta rate limit reached; try again later");
    if (!res.ok) throw Error(`Okta returned HTTP ${res.status} for ${new URL(path, origin).pathname}`);
    const page = await res.json();
    if (!Array.isArray(page)) throw Error("Invalid Okta page");
    out.push(...page);
    const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get("link") ?? "");
    url = next ? new URL(next[1]) : null;
  }
  return out;
}

export async function auditOktaLeavers(scope, { url, token, attribute = "employeeNumber" }, send = fetch) {
  const origin = oktaOrigin(url);
  if (!token) throw Error("Configure OKTA_API_TOKEN");
  if (!/^[A-Za-z][\w]{0,63}$/.test(attribute)) throw Error("Invalid Okta profile attribute");
  const coverage = { users: false, assignments: false };
  const errors = [];
  const byEmployee = new Map();
  try {
    // search (not filter) also returns deprovisioned users, so a removed person reads as removed, not missing.
    for (const u of await readAll(origin, `/api/v1/users?limit=200&search=${encodeURIComponent(`profile.${attribute} pr`)}`, token, send)) {
      const id = u?.profile?.[attribute];
      if (id === undefined || id === null || id === "") continue;
      byEmployee.set(String(id), [...(byEmployee.get(String(id)) ?? []), { id: u.id, login: u.profile?.login ?? u.id, status: u.status }]);
    }
    coverage.users = true;
  } catch (e) {
    errors.push("users: " + e.message);
  }
  const results = [];
  let assignmentsOk = true;
  for (const e of scope.employees.filter((x) => x.status === "terminated")) {
    const base = { employeeId: e.id };
    if (!coverage.users) {
      results.push({ ...base, decision: "UNKNOWN", reason: "Okta users could not be read" });
      continue;
    }
    const found = byEmployee.get(e.id) ?? [];
    if (!found.length) {
      results.push({ ...base, decision: "UNKNOWN", reason: `No Okta user carries this employee ID in profile.${attribute}` });
      continue;
    }
    for (const u of found) {
      if (NO_SIGN_IN.has(u.status)) {
        results.push({ ...base, account: u.login, decision: "NO_ACCESS", notes: ["Okta status " + u.status] });
        continue;
      }
      const paths = ["Okta user is " + u.status + " and can sign in"];
      try {
        for (const g of await readAll(origin, `/api/v1/users/${encodeURIComponent(u.id)}/groups`, token, send))
          if (g?.type !== "BUILT_IN") paths.push("Group " + (g?.profile?.name ?? g?.id));
        for (const a of await readAll(origin, `/api/v1/users/${encodeURIComponent(u.id)}/appLinks`, token, send))
          paths.push("App " + (a?.label ?? a?.appName));
      } catch (err) {
        assignmentsOk = false;
        errors.push("assignments for one user: " + err.message);
      }
      results.push({ ...base, account: u.login, decision: "ACCESS_RETAINED", paths: [...new Set(paths)].slice(0, 200) });
    }
  }
  coverage.assignments = coverage.users && assignmentsOk;
  const host = new URL(origin).hostname;
  return {
    format, system: "okta", source: "okta:" + host, hrObserved: scope.hrObserved ?? null, observedAt: new Date().toISOString(),
    coverage, errors: errors.slice(0, 50), summary: summarize(results), results,
  };
}

// Executor: suspend the user (sign-in blocked, reversible) and clear their sessions.
export async function suspendOktaUser(work, { url, token }, send = fetch) {
  const origin = oktaOrigin(url);
  if (!token) throw Error("Configure OKTA_API_TOKEN");
  const headers = { Authorization: auth(token), Accept: "application/json" };
  const find = await send(new URL(`/api/v1/users/${encodeURIComponent(work.account)}`, origin), { headers, redirect: "error", signal: AbortSignal.timeout(30000) });
  if (find.status === 404) return "user no longer exists";
  if (!find.ok) throw Error("Okta user lookup failed with HTTP " + find.status);
  const user = await find.json();
  const steps = [];
  if (user.status === "SUSPENDED" || user.status === "DEPROVISIONED") steps.push("user was already " + user.status.toLowerCase());
  else {
    const res = await send(new URL(`/api/v1/users/${encodeURIComponent(user.id)}/lifecycle/suspend`, origin), { method: "POST", headers, redirect: "error", signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw Error("Okta refused to suspend the user with HTTP " + res.status);
    steps.push("suspended the user");
  }
  const clear = await send(new URL(`/api/v1/users/${encodeURIComponent(user.id)}/sessions?oauthTokens=true`, origin), { method: "DELETE", headers, redirect: "error", signal: AbortSignal.timeout(30000) });
  if (!clear.ok && clear.status !== 404) throw Error("User suspended, but clearing sessions failed with HTTP " + clear.status);
  steps.push("cleared sessions and OAuth tokens");
  return steps.join("; ");
}
