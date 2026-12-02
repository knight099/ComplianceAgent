import test from "node:test";
import assert from "node:assert/strict";
import { inventoryOAuthApps, scopeRisk, validateOAuthApps } from "../connectors/entra/oauth-apps.mjs";
import { renderAuditPdf } from "../lib/audit-report.mjs";

const TENANT = "11111111-1111-1111-1111-111111111111";
const GRAPH = { id: "sp-graph", appId: "00000003-0000-0000-c000-000000000000", displayName: "Microsoft Graph", appOwnerOrganizationId: "f8cdef31-a31e-4b4a-93e4-5f571e91255a",
  appRoles: [{ id: "role-mail", value: "Mail.Read" }, { id: "role-users", value: "User.Read.All" }] };
const sps = [
  GRAPH,
  { id: "sp-mailer", appId: "a1", displayName: "QuickMail Sync", publisherName: "QuickMail", appOwnerOrganizationId: "x-tenant" },
  { id: "sp-hr", appId: "a2", displayName: "HR Portal", appOwnerOrganizationId: TENANT },
  { id: "sp-cal", appId: "a3", displayName: "Calendly-like", verifiedPublisher: { displayName: "Sched Inc", verifiedPublisherId: "123" }, appOwnerOrganizationId: "y" },
  { id: "sp-unverified", appId: "a4", displayName: "Survey Tool", publisherName: "Unknown", appOwnerOrganizationId: "z" },
  { id: "sp-teams", appId: "a5", displayName: "Microsoft Teams", appOwnerOrganizationId: "f8cdef31-a31e-4b4a-93e4-5f571e91255a" },
];
const grants = [
  { clientId: "sp-mailer", consentType: "Principal", principalId: "user-1", resourceId: "sp-graph", scope: "Mail.ReadWrite offline_access" },
  { clientId: "sp-mailer", consentType: "Principal", principalId: "user-2", resourceId: "sp-graph", scope: "Mail.ReadWrite" },
  { clientId: "sp-cal", consentType: "AllPrincipals", resourceId: "sp-graph", scope: "openid profile Calendars.Read" },
  { clientId: "sp-unverified", consentType: "Principal", principalId: "user-3", resourceId: "sp-graph", scope: "User.Read.All" },
  { clientId: "sp-teams", consentType: "AllPrincipals", resourceId: "sp-graph", scope: "Files.ReadWrite.All" },
];
const roles = [{ principalId: "sp-hr", principalType: "ServicePrincipal", appRoleId: "role-users" }, { principalId: "sp-hr", principalType: "ServicePrincipal", appRoleId: "role-mail" }];

function graph({ failGrants = false } = {}) {
  const calls = [];
  const page = (value, next) => ({ ok: true, status: 200, json: async () => ({ value, ...(next ? { "@odata.nextLink": next } : {}) }) });
  return {
    calls,
    send: async (url) => {
      calls.push(url.pathname + url.search);
      if (url.pathname === "/v1.0/servicePrincipals" && !url.searchParams.get("$skiptoken")) return page(sps.slice(0, 3), "https://graph.microsoft.com/v1.0/servicePrincipals?$skiptoken=2");
      if (url.pathname === "/v1.0/servicePrincipals") return page(sps.slice(3));
      if (url.pathname === "/v1.0/oauth2PermissionGrants") return failGrants ? { ok: false, status: 403, json: async () => ({}) } : page(grants);
      if (url.pathname === "/v1.0/servicePrincipals/sp-graph/appRoleAssignedTo") return page(roles);
      return { ok: false, status: 404, json: async () => ({}) };
    },
  };
}

test("inventories third-party and internal apps with OAuth access and grades them", async () => {
  const g = graph();
  const r = validateOAuthApps(await inventoryOAuthApps({ token: "t", tenant: "contoso.onmicrosoft.com", tenantId: TENANT }, g.send));
  const by = Object.fromEntries(r.apps.map((a) => [a.name, a]));
  assert.ok(!by["Microsoft Teams"] && !by["Microsoft Graph"], "Microsoft's own apps are left out");
  assert.equal(by["QuickMail Sync"].risk, "high");
  assert.deepEqual(by["QuickMail Sync"].delegated, [{ resource: "Microsoft Graph", allUsers: false, users: 2, scopes: ["Mail.ReadWrite", "offline_access"] }]);
  assert.ok(!JSON.stringify(r).includes("user-1"), "per-user consent is a count, not who");
  assert.equal(by["HR Portal"].owner, "internal");
  assert.deepEqual(by["HR Portal"].application, ["Mail.Read", "User.Read.All"]);
  assert.equal(by["HR Portal"].risk, "high");
  assert.ok(by["HR Portal"].reasons.includes("application permissions act without a signed-in user"));
  assert.equal(by["Calendly-like"].risk, "medium");
  assert.ok(by["Calendly-like"].reasons.includes("consented for all users"));
  assert.equal(by["Survey Tool"].risk, "high", "unverified third party with directory read");
  assert.deepEqual(r.summary, { apps: 4, high: 3, thirdParty: 3 });
  assert.equal(r.apps[0].risk, "high", "highest risk first");
  assert.equal(r.coverage.complete, true);
});

test("an unreadable consent list is reported, not treated as no consents", async () => {
  const r = await inventoryOAuthApps({ token: "t", tenant: "contoso" }, graph({ failGrants: true }).send);
  assert.equal(r.coverage.complete, false);
  assert.match(r.errors[0], /Delegated consent grants could not be read/);
  await assert.rejects(inventoryOAuthApps({ token: "t", tenant: "contoso" }, async () => ({ ok: true, json: async () => ({ value: [], "@odata.nextLink": "https://evil.example/v1.0/servicePrincipals" }) })), /continuation/);
});

test("scope grading, validation and the audit report section", async () => {
  assert.equal(scopeRisk("Files.ReadWrite.All"), "high");
  assert.equal(scopeRisk("User.Read.All"), "medium");
  assert.equal(scopeRisk("openid"), "low");
  const r = await inventoryOAuthApps({ token: "t", tenant: "contoso", tenantId: TENANT }, graph().send);
  assert.throws(() => validateOAuthApps({ ...r, apps: [{ ...r.apps[0], delegated: [{ principalId: "u" }] }] }), /count/);
  const empty = { people: [], removals: [], sharing: [], laptops: [], ai: [], reviews: [], leaverReports: [], apps: [{ ...r, id: "f".repeat(64) }] };
  const { pdf, summary } = renderAuditPdf(empty, { organization: "o", generatedBy: "a", reportId: "r", keyId: "k" });
  const text = pdf.toString("latin1");
  assert.ok(text.includes("Apps with OAuth access to Microsoft 365") && text.includes("QuickMail Sync") && text.includes("f".repeat(64)));
  assert.equal(summary.highRiskApps, 3);
});
