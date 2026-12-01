// Shadow SaaS inventory: every app with OAuth access to the Microsoft tenant, what it can reach,
// and who consented. Read-only, Microsoft Graph application permission Application.Read.All
// (plus Directory.Read.All for consent grants on some tenants).
//
// Delegated grants come from oauth2PermissionGrants (consent for all users, or per user: only the
// number of users is kept, never who). Application permissions come from the app role assignments
// on resource service principals such as Microsoft Graph.
export const format = "complyos.oauth-apps/v1";
const origin = "https://graph.microsoft.com";
const GRAPH_APP_ID = "00000003-0000-0000-c000-000000000000";

// Scopes that reach mail, files, the directory or act for everyone. Matched case-insensitively.
export const highRisk = [
  "mail.read", "mail.readwrite", "mail.send", "mail.readbasic.all", "mailboxsettings.readwrite", "full_access_as_app", "exchange.manageasapp",
  "files.read.all", "files.readwrite.all", "sites.read.all", "sites.readwrite.all", "sites.fullcontrol.all", "sites.manage.all",
  "directory.readwrite.all", "directory.accessasuser.all", "user.readwrite.all", "group.readwrite.all", "groupmember.readwrite.all",
  "rolemanagement.readwrite.directory", "approleassignment.readwrite.all", "application.readwrite.all", "policy.readwrite.conditionalaccess",
  "user_impersonation", "chat.read.all", "chat.readwrite.all", "channelmessage.read.all", "calendars.readwrite", "contacts.readwrite",
  "notes.readwrite.all", "people.read.all", "auditlog.read.all",
];
export const mediumRisk = ["user.read.all", "directory.read.all", "group.read.all", "calendars.read", "contacts.read", "files.read", "files.readwrite", "mail.readbasic", "offline_access"];

export function scopeRisk(scope) {
  const s = scope.toLowerCase();
  return highRisk.includes(s) ? "high" : mediumRisk.includes(s) ? "medium" : "low";
}

async function all(path, token, send) {
  const out = [];
  let url = new URL(origin + path);
  const seen = new Set();
  const base = url.pathname;
  while (url) {
    if (url.origin !== origin || url.pathname !== base || seen.has(url.href)) throw Error("Invalid Graph continuation");
    seen.add(url.href);
    const res = await send(url, { headers: { Authorization: "Bearer " + token, ConsistencyLevel: "eventual" }, redirect: "error", signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw Error(`Graph returned HTTP ${res.status} for ${base}`);
    const page = await res.json();
    if (!Array.isArray(page.value)) throw Error("Invalid Graph page for " + base);
    out.push(...page.value);
    url = page["@odata.nextLink"] ? new URL(page["@odata.nextLink"]) : null;
  }
  return out;
}

export async function inventoryOAuthApps({ token, tenant, tenantId }, send = fetch) {
  if (!token) throw Error("Configure ENTRA_ACCESS_TOKEN");
  if (!/^[\w.-]{1,100}$/.test(tenant ?? "")) throw Error("Set ENTRA_TENANT to the tenant ID or domain");
  const errors = [];
  const sps = await all("/v1.0/servicePrincipals?$select=id,appId,displayName,publisherName,verifiedPublisher,appOwnerOrganizationId,accountEnabled,servicePrincipalType,appRoles&$top=999", token, send);
  const byId = new Map(sps.map((s) => [s.id, s]));
  let grants = [];
  try {
    grants = await all("/v1.0/oauth2PermissionGrants?$top=999", token, send);
  } catch (e) {
    errors.push("Delegated consent grants could not be read: " + e.message);
  }
  // Application permissions on Microsoft Graph (the resource almost every SaaS app asks for).
  const graph = sps.find((s) => s.appId === GRAPH_APP_ID);
  let appRoles = [];
  if (graph) {
    try {
      appRoles = await all(`/v1.0/servicePrincipals/${encodeURIComponent(graph.id)}/appRoleAssignedTo?$top=999`, token, send);
    } catch (e) {
      errors.push("Application permissions could not be read: " + e.message);
    }
  } else errors.push("Microsoft Graph service principal not found; application permissions not read");
  const roleName = new Map((graph?.appRoles ?? []).map((r) => [r.id, r.value]));

  const apps = new Map();
  const app = (spId) => {
    const sp = byId.get(spId);
    if (!sp) return null;
    if (!apps.has(spId)) {
      const firstParty = sp.appOwnerOrganizationId === "f8cdef31-a31e-4b4a-93e4-5f571e91255a" || sp.appOwnerOrganizationId === "72f988bf-86f1-41af-91ab-2d7cd011db47";
      apps.set(spId, {
        appId: sp.appId, name: String(sp.displayName ?? sp.appId).slice(0, 200), publisher: sp.verifiedPublisher?.displayName ?? sp.publisherName ?? null,
        verifiedPublisher: Boolean(sp.verifiedPublisher?.verifiedPublisherId),
        owner: firstParty ? "microsoft" : tenantId && sp.appOwnerOrganizationId === tenantId ? "internal" : "third-party",
        enabled: sp.accountEnabled !== false,
        delegated: [], application: [],
      });
    }
    return apps.get(spId);
  };
  for (const g of grants) {
    const a = app(g.clientId);
    if (!a) continue;
    const resource = byId.get(g.resourceId)?.displayName ?? g.resourceId;
    const scopes = String(g.scope ?? "").split(/\s+/).filter(Boolean);
    let entry = a.delegated.find((d) => d.resource === resource && d.allUsers === (g.consentType === "AllPrincipals"));
    if (!entry) a.delegated.push((entry = { resource, allUsers: g.consentType === "AllPrincipals", users: 0, scopes: [] }));
    if (g.consentType !== "AllPrincipals") entry.users++;
    entry.scopes = [...new Set([...entry.scopes, ...scopes])].sort();
  }
  for (const r of appRoles) {
    if (r.principalType !== "ServicePrincipal") continue;
    const a = app(r.principalId);
    if (!a) continue;
    const v = roleName.get(r.appRoleId) ?? r.appRoleId;
    if (!a.application.includes(v)) a.application.push(v);
  }
  const rank = { high: 3, medium: 2, low: 1 };
  const out = [...apps.values()].filter((a) => a.owner !== "microsoft").map((a) => {
    const scopes = [...a.application, ...a.delegated.flatMap((d) => d.scopes)];
    const risky = [...new Set(scopes.filter((s) => scopeRisk(s) === "high"))].sort();
    let risk = scopes.reduce((m, s) => (rank[scopeRisk(s)] > rank[m] ? scopeRisk(s) : m), "low");
    // Application permissions act without any user; an unverified third party with data scopes is riskier.
    if (risk === "medium" && a.owner === "third-party" && !a.verifiedPublisher) risk = "high";
    const reasons = [
      ...risky.map((s) => "can use " + s),
      ...(a.application.length ? ["application permissions act without a signed-in user"] : []),
      ...(a.delegated.some((d) => d.allUsers) ? ["consented for all users"] : []),
      ...(a.owner === "third-party" && !a.verifiedPublisher ? ["publisher not verified"] : []),
    ];
    return { ...a, application: a.application.sort(), risk, reasons };
  }).sort((x, y) => rank[y.risk] - rank[x.risk] || x.name.localeCompare(y.name));
  return {
    format, system: "entra", source: "entra:" + tenant, observedAt: new Date().toISOString(),
    coverage: { complete: errors.length === 0 }, errors,
    summary: { apps: out.length, high: out.filter((a) => a.risk === "high").length, thirdParty: out.filter((a) => a.owner === "third-party").length },
    apps: out,
  };
}

export function validateOAuthApps(r) {
  const fail = (m) => { throw Error("Invalid app inventory: " + m); };
  if (r?.format !== format || r.system !== "entra") fail("format");
  if (typeof r.source !== "string" || !/^entra:[\w.-]{1,100}$/.test(r.source)) fail("source");
  if (!Number.isFinite(Date.parse(r.observedAt))) fail("observedAt");
  if (!Array.isArray(r.apps) || r.apps.length > 50000 || !Array.isArray(r.errors)) fail("apps");
  for (const a of r.apps) {
    if (typeof a.name !== "string" || !["high", "medium", "low"].includes(a.risk) || !Array.isArray(a.delegated) || !Array.isArray(a.application)) fail("app");
    // Per-user consents carry counts only.
    if (a.delegated.some((d) => "principalId" in d || "principals" in d)) fail("per-user consent must be a count");
  }
  return r;
}
