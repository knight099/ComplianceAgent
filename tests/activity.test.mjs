import test from "node:test";
import assert from "node:assert/strict";
process.env.DATABASE_URL ??= "postgres://localhost/unused";
const { collectEntraSignIns, unmanaged, requiresManagedDevice } = await import("../connectors/activity/entra-signins.mjs");
const { collectM365Downloads } = await import("../connectors/activity/m365-downloads.mjs");
const { collectPostgresReads } = await import("../connectors/activity/postgres-reads.mjs");
const { activityFindings, libraryFor, validateActivity } = await import("../lib/activity.mjs");

const NOW = Date.parse("2026-12-29T12:00:00Z");
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

test("managed means enrolled, compliant or joined; registered personal devices are not managed", () => {
  assert.equal(unmanaged({ isManaged: true }), false);
  assert.equal(unmanaged({ isCompliant: true }), false);
  assert.equal(unmanaged({ trustType: "Azure AD joined" }), false);
  assert.equal(unmanaged({ trustType: "Hybrid Azure AD joined" }), false);
  assert.equal(unmanaged({ trustType: "Azure AD registered" }), true);
  assert.equal(unmanaged({}), true);
});

test("a Conditional Access policy only counts when it is on, covers everyone and Office 365, and requires a managed device", () => {
  const good = { displayName: "Require compliant device", state: "enabled", grantControls: { builtInControls: ["mfa", "compliantDevice"] },
    conditions: { users: { includeUsers: ["All"] }, applications: { includeApplications: ["Office365"] } } };
  assert.equal(requiresManagedDevice([good]).required, true);
  assert.equal(requiresManagedDevice([{ ...good, state: "enabledForReportingButNotEnforced" }]).required, false);
  assert.equal(requiresManagedDevice([{ ...good, conditions: { ...good.conditions, users: { includeUsers: ["group-1"] } } }]).required, false);
  assert.equal(requiresManagedDevice([{ ...good, grantControls: { builtInControls: ["mfa"] } }]).required, false);
});

test("Entra sign-ins are grouped per person and unmanaged device, with employee IDs and the policy gap", async () => {
  const calls = [];
  const send = async (url) => {
    calls.push(url.href);
    if (url.pathname === "/v1.0/users") return json({ value: [{ id: "u1", employeeId: "EMP1" }, { id: "u2", employeeId: "EMP2" }] });
    if (url.pathname === "/v1.0/auditLogs/signIns") {
      assert.match(decodeURIComponent(url.search), /createdDateTime ge 2026-12-28T12:00:00.000Z and status\/errorCode eq 0/);
      return json({ value: [
        { userId: "u1", userPrincipalName: "asha@acme.in", appDisplayName: "Office 365 SharePoint Online", createdDateTime: "2026-12-29T09:00:00Z", deviceDetail: { operatingSystem: "Windows 11", browser: "Chrome" }, location: { countryOrRegion: "IN" } },
        { userId: "u1", userPrincipalName: "asha@acme.in", appDisplayName: "Microsoft Teams", createdDateTime: "2026-12-29T10:00:00Z", deviceDetail: { operatingSystem: "Windows 11", browser: "Chrome" }, location: { countryOrRegion: "SG" } },
        { userId: "u2", userPrincipalName: "ravi@acme.in", appDisplayName: "Office 365 Exchange Online", createdDateTime: "2026-12-29T08:00:00Z", deviceDetail: { displayName: "RAVI-LT", isManaged: true, isCompliant: true } },
        { userId: "u2", userPrincipalName: "ravi@acme.in", appDisplayName: "Some HR app", createdDateTime: "2026-12-29T08:00:00Z", deviceDetail: { operatingSystem: "iOS" } },
      ], "@odata.nextLink": undefined });
    }
    if (url.pathname === "/v1.0/identity/conditionalAccess/policies") return json({ value: [{ displayName: "MFA", state: "enabled", grantControls: { builtInControls: ["mfa"] }, conditions: {} }] });
    throw Error("unexpected " + url.href);
  };
  const r = await collectEntraSignIns({ token: "t", tenant: "acme.in" }, send, NOW);
  assert.equal(r.kind, "sign-ins");
  assert.deepEqual(r.summary, { signIns: 4, fromUnmanagedDevices: 2, people: 1 });
  assert.equal(r.signIns.length, 1);
  assert.deepEqual(r.signIns[0].apps, ["Office 365 SharePoint Online", "Microsoft Teams"]);
  assert.deepEqual(r.signIns[0].countries, ["IN", "SG"]);
  assert.equal(r.signIns[0].employeeId, "EMP1");
  assert.equal(r.signIns[0].count, 2);
  assert.equal(r.policy.requireManagedDevice, false);
  assert.equal(r.coverage.complete, true);
  validateActivity(r);
});

test("a missing sign-in permission or licence is reported plainly, not thrown", async () => {
  const send = async (url) => (url.pathname === "/v1.0/auditLogs/signIns" ? json({ error: { code: "Authentication_RequestFromNonPremiumTenantOrB2CTenant" } }, 403) : json({ value: [] }));
  const r = await collectEntraSignIns({ token: "t", tenant: "acme.in" }, send, NOW);
  assert.equal(r.coverage.complete, false);
  assert.match(r.errors.join(), /AuditLog.Read.All .* P1\/P2/);
});

test("Microsoft 365 downloads come from the audit feed, grouped per person and file, with employee IDs", async () => {
  const tenant = "11111111-2222-3333-4444-555555555555";
  const send = async (url, init = {}) => {
    if (url.pathname.endsWith("/subscriptions/start")) return json({ error: { code: "AF20024", message: "The subscription is already enabled" } }, 400);
    if (url.pathname.endsWith("/subscriptions/content")) {
      if (url.searchParams.get("page") === "2") return json([{ contentUri: `https://manage.office.com/api/v1.0/${tenant}/activity/feed/audit/b2` }]);
      return json([{ contentUri: `https://manage.office.com/api/v1.0/${tenant}/activity/feed/audit/b1` }, { contentUri: "https://evil.example/x" }], 200,
        { NextPageUri: `https://manage.office.com/api/v1.0/${tenant}/activity/feed/subscriptions/content?contentType=Audit.SharePoint&page=2` });
    }
    if (url.pathname.endsWith("/audit/b1")) return json([
      { Operation: "FileDownloaded", UserId: "Asha@acme.in", ObjectId: "https://acme.sharepoint.com/sites/HR/Shared Documents/Salaries 2026.xlsx", SourceFileName: "Salaries 2026.xlsx", SiteUrl: "https://acme.sharepoint.com/sites/HR/", CreationTime: "2026-12-29T09:00:00", IsManagedDevice: false },
      { Operation: "FileDownloaded", UserId: "Asha@acme.in", ObjectId: "https://acme.sharepoint.com/sites/HR/Shared Documents/Salaries 2026.xlsx", CreationTime: "2026-12-29T09:05:00" },
      { Operation: "FileAccessed", UserId: "ravi@acme.in", ObjectId: "https://acme.sharepoint.com/sites/HR/Shared Documents/x.docx", CreationTime: "2026-12-29T09:00:00" },
    ]);
    if (url.pathname.endsWith("/audit/b2")) return json([{ Operation: "FileSyncDownloadedFull", UserId: "ravi@acme.in", ObjectId: "https://acme.sharepoint.com/sites/Eng/Docs/a.md", CreationTime: "2026-12-29T07:00:00" }]);
    if (url.hostname === "graph.microsoft.com") return json({ value: [{ userPrincipalName: "asha@acme.in", employeeId: "EMP1" }] });
    if (url.hostname === "evil.example") throw Error("followed a foreign link");
    throw Error("unexpected " + url.href + " " + init.method);
  };
  const r = await collectM365Downloads({ token: "m", graphToken: "g", tenant }, send, NOW);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.summary, { downloads: 3, files: 2, people: 2 });
  const asha = r.downloads.find((d) => d.user === "Asha@acme.in");
  assert.equal(asha.count, 2);
  assert.equal(asha.managed, false);
  assert.equal(asha.employeeId, "EMP1");
  assert.equal(r.downloads.find((d) => d.user === "ravi@acme.in").employeeId, null);
  validateActivity(r);
  await assert.rejects(collectM365Downloads({ token: "m", tenant: "acme.in" }, send, NOW), /GUID/);
});

test("PostgreSQL reads are counted per login and table, as the change since the previous run", async () => {
  const rows = [
    { role: "asha", query: "SELECT * FROM salaries WHERE id > $1", calls: 3, rows: 52000 },
    { role: "asha", query: "select s.* from public.salaries s join employees e on e.id = s.emp", calls: 1, rows: 1000 },
    { role: "payroll_app", query: "SELECT * FROM salaries", calls: 900, rows: 90000 },
    { role: "asha", query: "SELECT 1", calls: 5, rows: 5 },
  ];
  const query = async () => ({ rows });
  const first = await collectPostgresReads(query, { source: "payroll" }, NOW);
  const total = (r, table) => first.totals.list.find((x) => x.role === r && x.table === table).rows;
  assert.equal(total("asha", "public.salaries"), 53000);
  assert.equal(total("asha", "public.employees"), 1000);
  assert.ok(!JSON.stringify(first.totals).includes("\\u0000"), "storable in a database");
  const second = await collectPostgresReads(async () => ({ rows: rows.map((r) => (r.role === "asha" ? { ...r, rows: r.rows + 20000 } : r)) }), { source: "payroll", previous: first.totals }, NOW + 3600e3);
  const asha = second.report.reads.find((x) => x.role === "asha" && x.table === "public.salaries");
  assert.equal(asha.rows, 40000);
  assert.equal(second.report.reads.find((x) => x.role === "payroll_app"), undefined, "no change since the previous run");
  // A statistics reset counts from zero.
  const reset = await collectPostgresReads(async () => ({ rows: [{ role: "asha", query: "SELECT * FROM salaries", calls: 1, rows: 5000 }] }), { source: "payroll", previous: second.totals }, NOW);
  assert.equal(reset.report.reads[0].rows, 5000);
  const missing = await collectPostgresReads(async () => { throw Error('relation "pg_stat_statements" does not exist'); }, { source: "payroll" }, NOW);
  assert.match(missing.report.errors[0], /pg_read_all_stats/);
  validateActivity(second.report);
});

test("files are matched to the most specific confidential library", () => {
  const libs = [{ url: "https://acme.sharepoint.com/sites/hr/shared documents", location: "HR / Documents" }, { url: "https://acme.sharepoint.com/sites/hr/shared documents/payroll", location: "HR / Payroll" }];
  assert.equal(libraryFor("https://acme.sharepoint.com/sites/HR/Shared%20Documents/a.xlsx", libs).location, "HR / Documents");
  assert.equal(libraryFor("https://acme.sharepoint.com/sites/HR/Shared Documents/Payroll/b.xlsx", libs).location, "HR / Payroll");
  assert.equal(libraryFor("https://acme.sharepoint.com/sites/HR/Shared Documents2/c.xlsx", libs), null);
});

test("findings: policy gap, unmanaged sign-ins, confidential, mass and leaver downloads, bulk reads by people only", () => {
  const classifications = [
    { system: "m365", source: "m365:t", report: { entries: [
      { kind: "library", location: "HR / Documents", url: "https://acme.sharepoint.com/sites/HR/Shared Documents", level: "personal", categories: ["pan", "bank account"] },
      { kind: "library", location: "Eng / Docs", url: "https://acme.sharepoint.com/sites/Eng/Docs", level: "none", categories: [] },
    ] } },
    { system: "postgres", source: "payroll", report: { entries: [{ kind: "table", location: "public.salaries", level: "financial", categories: ["bank account"] }, { kind: "table", location: "public.audit", level: "none", categories: [] }] } },
  ];
  const many = Array.from({ length: 120 }, (_, i) => ({ user: "copier@acme.in", file: `https://acme.sharepoint.com/sites/Eng/Docs/f${i}.md`, count: 1, first: "2026-12-29T01:00:00Z", last: "2026-12-29T02:00:00Z", managed: true }));
  const reports = [
    { kind: "sign-ins", source: "entra:t", observedAt: "2026-12-29T12:00:00Z", policy: { requireManagedDevice: false },
      signIns: [{ user: "asha@acme.in", employeeId: "EMP1", leaver: false, device: { name: "Windows 11 · Chrome", registered: false }, apps: ["SharePoint"], count: 2, countries: ["IN"], first: "a", last: "b" },
        { user: "old@acme.in", employeeId: "EMP9", leaver: true, device: { name: "iOS · Safari", registered: false }, apps: ["Outlook"], count: 1, countries: [], first: "a", last: "b" }] },
    { kind: "downloads", source: "m365:t", observedAt: "2026-12-29T12:00:00Z", downloads: [
      { user: "asha@acme.in", employeeId: "EMP1", leaver: false, file: "https://acme.sharepoint.com/sites/HR/Shared%20Documents/Salaries.xlsx", count: 2, managed: false, first: "2026-12-29T09:00:00Z", last: "2026-12-29T09:05:00Z" },
      { user: "ravi@acme.in", employeeId: "EMP2", leaver: false, file: "https://acme.sharepoint.com/sites/HR/Shared Documents/Policy.docx", count: 1, managed: null, first: "2026-12-29T09:00:00Z", last: "2026-12-29T09:00:00Z" },
      { user: "old@acme.in", employeeId: "EMP9", leaver: true, file: "https://acme.sharepoint.com/sites/Eng/Docs/x.md", count: 1, managed: true, first: "2026-12-29T09:00:00Z", last: "2026-12-29T09:00:00Z" },
      ...many,
    ] },
    { kind: "reads", source: "payroll", observedAt: "2026-12-29T12:00:00Z", reads: [
      { role: "asha", table: "public.salaries", rows: 40000, calls: 3 },
      { role: "payroll_app", table: "public.salaries", rows: 900000, calls: 900 },
      { role: "asha", table: "public.audit", rows: 900000, calls: 1 },
      { role: "ravi", table: "public.salaries", rows: 50, calls: 1 },
    ] },
  ];
  const f = activityFindings({ reports, classifications, serviceRoles: ["PAYROLL_APP"] }, {});
  const by = (kind) => f.filter((x) => x.kind === kind);
  assert.equal(by("no-device-policy").length, 1);
  assert.equal(by("unmanaged-signin").length, 2);
  assert.equal(by("unmanaged-signin").find((x) => x.leaver).severity, "high");
  const conf = by("confidential-download");
  assert.equal(conf.length, 2);
  assert.equal(conf.find((x) => x.person === "asha@acme.in").severity, "high", "unmanaged device");
  assert.equal(conf.find((x) => x.person === "ravi@acme.in").severity, "medium");
  assert.match(conf[0].detail, /pan, bank account/);
  assert.deepEqual(by("mass-download").map((x) => x.person), ["copier@acme.in"]);
  assert.deepEqual(by("leaver-download").map((x) => x.person), ["old@acme.in"]);
  assert.deepEqual(by("bulk-read").map((x) => x.account), ["asha"], "service login, non-sensitive table and small reads are not flagged");
  assert.equal(f[0].severity, "high");
  assert.equal(new Set(f.map((x) => x.id)).size, f.length);
});

test("activity reports never carry contents or values", () => {
  const base = { format: "complyos.activity/v1", kind: "reads", source: "payroll", observedAt: "2026-12-29T12:00:00Z", errors: [] };
  assert.throws(() => validateActivity({ ...base, reads: [{ role: "a", table: "t", rows: 1, values: ["x"] }] }), /values/);
  assert.throws(() => validateActivity({ ...base, source: "bad source" }), /source/);
  assert.throws(() => validateActivity({ ...base, kind: "keystrokes", reads: [] }), /kind/);
  assert.ok(validateActivity({ ...base, reads: [{ role: "a", table: "t", rows: 1 }] }));
});
