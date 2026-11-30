// Read-only Entra ID check: does a terminated employee still have an enabled account?
// Needs Microsoft Graph User.Read.All (application permission).
import { format, summarize } from "../../lib/leaver-access-contract.mjs";

const origin = "https://graph.microsoft.com";

export async function auditEntraLeavers(scope, { token, tenant }, send = fetch) {
  if (!token) throw Error("Configure ENTRA_ACCESS_TOKEN");
  if (!/^[\w.-]{1,100}$/.test(tenant ?? "")) throw Error("Set ENTRA_TENANT to the tenant ID or domain");
  const accounts = new Map();
  let url = new URL(origin + "/v1.0/users?$select=id,employeeId,accountEnabled&$top=999");
  let complete = false;
  const errors = [];
  const seen = new Set();
  try {
    while (url) {
      if (url.origin !== origin || url.pathname !== "/v1.0/users" || seen.has(url.href)) throw Error("Invalid directory continuation");
      seen.add(url.href);
      const res = await send(url, { headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw Error("Directory read failed with HTTP " + res.status);
      const page = await res.json();
      if (!Array.isArray(page.value)) throw Error("Invalid directory page");
      for (const u of page.value) {
        if (typeof u?.id !== "string" || typeof u.employeeId !== "string") continue;
        accounts.set(u.employeeId, [...(accounts.get(u.employeeId) ?? []), { id: u.id, enabled: u.accountEnabled === true }]);
      }
      url = page["@odata.nextLink"] ? new URL(page["@odata.nextLink"]) : null;
    }
    complete = true;
  } catch (e) {
    errors.push(e.message);
  }
  const results = scope.employees.filter((e) => e.status === "terminated").map((e) => {
    const base = { employeeId: e.id };
    if (!complete) return { ...base, decision: "UNKNOWN", reason: "Entra ID could not be read completely" };
    const found = accounts.get(e.id) ?? [];
    if (found.length === 0) return { ...base, decision: "UNKNOWN", reason: "No Entra account carries this employee ID" };
    if (found.length > 1) return { ...base, decision: "UNKNOWN", reason: "Several Entra accounts carry this employee ID" };
    const [a] = found;
    return a.enabled
      ? { ...base, account: a.id, decision: "ACCESS_RETAINED", paths: ["Enabled Entra ID account"] }
      : { ...base, account: a.id, decision: "NO_ACCESS" };
  });
  return {
    format, system: "entra", source: "entra:" + tenant, hrObserved: scope.hrObserved ?? null,
    observedAt: new Date().toISOString(), coverage: { users: complete }, errors, summary: summarize(results), results,
  };
}
