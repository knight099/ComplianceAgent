// Entra ID sign-ins from devices the company does not manage, and whether Conditional Access
// requires a managed device at all. Read-only, Microsoft Graph application permissions
// AuditLog.Read.All (sign-in logs, needs Entra ID P1 or P2) and Policy.Read.All.
// Only successful sign-ins are kept. For each person and unmanaged device: which apps, how often,
// first and last time, and the country. No message content, no file names.
import { LIMITS, format, pages, windowOf } from "./common.mjs";

const GRAPH = "https://graph.microsoft.com";
const OFFICE_APPS = /sharepoint|onedrive|exchange|outlook|teams|office 365|microsoft 365|azure portal|power bi/i;

// Managed: enrolled in device management, compliant, or joined to the company directory. A device
// that is only "registered" (a personal device added by its owner) is not managed.
export function unmanaged(device = {}) {
  return device.isManaged !== true && device.isCompliant !== true && !/joined/i.test(String(device.trustType ?? ""));
}

// Does an enabled Conditional Access policy require a compliant or domain-joined device for
// everyone and for Office 365 (or all apps)?
export function requiresManagedDevice(policies) {
  const hits = policies.filter((p) => p.state === "enabled"
    && (p.grantControls?.builtInControls ?? []).some((c) => c === "compliantDevice" || c === "domainJoinedDevice")
    && (p.conditions?.users?.includeUsers ?? []).includes("All")
    && (p.conditions?.applications?.includeApplications ?? []).some((a) => a === "All" || a === "Office365"));
  return { required: hits.length > 0, policies: hits.map((p) => String(p.displayName ?? p.id).slice(0, 200)) };
}

export async function collectEntraSignIns({ token, tenant, hours = 24, sensitiveApps = null }, send = fetch, now = Date.now()) {
  if (!token) throw Error("Configure the Entra access token");
  const window = windowOf(hours, now);
  const errors = [];
  const coverage = { signIns: false, policies: false, users: false };
  const appMatch = sensitiveApps ? new RegExp(sensitiveApps.map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "i") : OFFICE_APPS;

  const employee = new Map();
  try {
    for await (const u of pages(`${GRAPH}/v1.0/users?$select=id,employeeId&$top=999`, token, send)) if (u.employeeId) employee.set(u.id, String(u.employeeId));
    coverage.users = true;
  } catch (e) {
    errors.push("users: " + e.message);
  }

  const groups = new Map();
  let total = 0, unmanagedCount = 0;
  try {
    const filter = encodeURIComponent(`createdDateTime ge ${window.from} and status/errorCode eq 0`);
    for await (const s of pages(`${GRAPH}/v1.0/auditLogs/signIns?$filter=${filter}&$top=999`, token, send, { max: 500 })) {
      total++;
      const d = s.deviceDetail ?? {};
      if (!unmanaged(d) || !appMatch.test(s.appDisplayName ?? "")) continue;
      unmanagedCount++;
      const device = String(d.displayName || `${d.operatingSystem ?? "unknown OS"} · ${d.browser ?? "unknown browser"}`).slice(0, 120);
      const key = (s.userId ?? s.userPrincipalName) + "\u0000" + device;
      let g = groups.get(key);
      if (!g) {
        if (groups.size >= LIMITS.signIns) continue;
        groups.set(key, g = { user: String(s.userPrincipalName ?? s.userId).slice(0, 200), employeeId: employee.get(s.userId) ?? null,
          device: { name: device, os: d.operatingSystem ?? null, browser: d.browser ?? null, managed: false, registered: Boolean(d.deviceId) },
          apps: [], count: 0, first: s.createdDateTime, last: s.createdDateTime, countries: [] });
      }
      g.count++;
      if (s.appDisplayName && !g.apps.includes(s.appDisplayName) && g.apps.length < 20) g.apps.push(String(s.appDisplayName).slice(0, 120));
      const c = s.location?.countryOrRegion;
      if (c && !g.countries.includes(c) && g.countries.length < 10) g.countries.push(c);
      if (s.createdDateTime < g.first) g.first = s.createdDateTime;
      if (s.createdDateTime > g.last) g.last = s.createdDateTime;
    }
    coverage.signIns = true;
  } catch (e) {
    errors.push("sign-ins: " + (e.status === 403 ? "permission AuditLog.Read.All is missing, or the tenant has no Entra ID P1/P2 licence" : e.message));
  }

  let policy = { required: null, policies: [] };
  try {
    const list = [];
    for await (const p of pages(`${GRAPH}/v1.0/identity/conditionalAccess/policies`, token, send)) if (list.length < LIMITS.policies) list.push(p);
    policy = requiresManagedDevice(list);
    coverage.policies = true;
  } catch (e) {
    errors.push("conditional access: " + (e.status === 403 ? "permission Policy.Read.All is missing" : e.message));
  }

  return {
    format, system: "entra", kind: "sign-ins", source: "entra:" + tenant, observedAt: new Date(now).toISOString(), window,
    coverage: { ...coverage, complete: coverage.signIns && coverage.policies }, errors: errors.slice(0, 20),
    summary: { signIns: total, fromUnmanagedDevices: unmanagedCount, people: new Set([...groups.values()].map((g) => g.user)).size },
    policy: { requireManagedDevice: policy.required, policies: policy.policies },
    signIns: [...groups.values()].sort((a, b) => b.count - a.count),
  };
}
