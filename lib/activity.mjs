// Activity findings: confidential data leaving the company's control.
//   - sign-ins to company apps from devices the company does not manage (Entra ID sign-in logs)
//   - no Conditional Access policy requiring a managed device
//   - downloads of files from libraries the data map marks as confidential (Microsoft 365 audit log)
//   - mass downloads, and any download by someone HR lists as having left
//   - bulk reads of sensitive tables by a person's database login rather than an application
// Reports carry counts per person, device, file and table only. Findings are worked out when read,
// from the latest report per source and kind, the data map and the reviewed list of service logins.
import { randomUUID } from "node:crypto";
import { scopedQuery } from "./store.mjs";
import { format } from "../connectors/activity/common.mjs";

const SENSITIVE = new Set(["restricted", "personal", "financial"]);
export const thresholds = (env = process.env) => ({
  massDownloads: Math.max(10, Number(env.ACTIVITY_MASS_DOWNLOADS || 100)),
  bulkRows: Math.max(100, Number(env.ACTIVITY_BULK_ROWS || 10000)),
});

export function validateActivity(r) {
  const fail = (m) => { throw Error("Invalid activity report: " + m); };
  if (r?.format !== format) fail("format");
  if (!["sign-ins", "downloads", "reads"].includes(r.kind)) fail("kind");
  if (typeof r.source !== "string" || !/^[A-Za-z0-9_.:@/-]{1,200}$/.test(r.source)) fail("source");
  if (!Number.isFinite(Date.parse(r.observedAt))) fail("observedAt");
  if (!Array.isArray(r.errors) || r.errors.length > 50) fail("errors");
  const list = r.kind === "sign-ins" ? r.signIns : r.kind === "downloads" ? r.downloads : r.reads;
  if (!Array.isArray(list) || list.length > 5000) fail("entries");
  for (const e of list) {
    if (!e || typeof e !== "object" || JSON.stringify(e).length > 4000) fail("entry");
    // Activity reports carry counts, never contents or values.
    if ("values" in e || "content" in e || "rowsData" in e || "samples" in e) fail("entries must not contain values");
    if (!Number.isFinite(e.count ?? e.rows)) fail("entry count");
  }
  return r;
}

export async function storeActivity(organization, receivedFrom, report) {
  validateActivity(report);
  const id = randomUUID();
  await scopedQuery("assessment", organization,
    "INSERT INTO activity_reports(organization_id,id,source,kind,observed_at,received_from,report) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [organization, id, report.source, report.kind, report.observedAt, receivedFrom, JSON.stringify(report)]);
  return { id };
}

export async function previousActivity(organization, source, kind) {
  return (await scopedQuery("assessment", organization,
    "SELECT report FROM activity_reports WHERE organization_id=$1 AND source=$2 AND kind=$3 ORDER BY observed_at DESC LIMIT 1", [organization, source, kind])).rows[0]?.report ?? null;
}

const norm = (u) => {
  try { return decodeURIComponent(String(u)).toLowerCase().replace(/\/+$/, ""); } catch { return String(u).toLowerCase().replace(/\/+$/, ""); }
};
// Most specific confidential library whose web address contains the file's address.
export function libraryFor(fileUrl, libraries) {
  const f = norm(fileUrl);
  let best = null;
  for (const l of libraries) if (f.startsWith(l.url + "/") && (!best || l.url.length > best.url.length)) best = l;
  return best;
}

export function activityFindings({ reports, classifications, serviceRoles = [] }, env = process.env) {
  const t = thresholds(env);
  const findings = [];
  const add = (f) => findings.push({ id: f.kind + ":" + f.source + ":" + f.key, ...f });
  const libraries = classifications.flatMap((c) => (c.system === "m365" ? c.report.entries : []))
    .filter((e) => e.kind === "library" && e.url && SENSITIVE.has(e.level)).map((e) => ({ url: norm(e.url), location: e.location, level: e.level, categories: e.categories }));
  const tables = new Map();
  for (const c of classifications) if (c.system === "postgres")
    for (const e of c.report.entries) if (e.kind === "table" && SENSITIVE.has(e.level)) tables.set(c.source + "\u0000" + e.location.toLowerCase(), e);
  const service = new Set(serviceRoles.map((r) => r.toLowerCase()));

  for (const r of reports) {
    const base = { source: r.source, observedAt: r.observedAt, window: r.window ?? null };
    if (r.kind === "sign-ins") {
      if (r.policy?.requireManagedDevice === false)
        add({ ...base, kind: "no-device-policy", key: "tenant", severity: "high", title: "No Conditional Access policy requires a managed device",
          detail: "Anyone with a password can open company apps and download files from a personal or shared computer.",
          fix: "Create a Conditional Access policy for all users and Office 365 that requires a compliant or Entra-joined device. Start it in report-only mode." });
      for (const s of r.signIns) {
        const leaver = s.leaver === true;
        add({ ...base, kind: "unmanaged-signin", key: s.user + ":" + s.device.name, severity: leaver ? "high" : "medium", person: s.user, employeeId: s.employeeId ?? null, leaver,
          title: (leaver ? "Someone who has left signed in" : "Sign-in") + " from a device the company does not manage",
          detail: `${s.count} sign-in${s.count === 1 ? "" : "s"} to ${s.apps.join(", ") || "company apps"} from ${s.device.name}${s.device.registered ? " (registered, not managed)" : ""}${s.countries.length ? ", " + s.countries.join(", ") : ""}.`,
          first: s.first, last: s.last,
          fix: leaver ? "Disable the account and revoke its sessions now." : "Confirm the device with the person. Enrol it in device management or block unmanaged devices with Conditional Access." });
      }
    }
    if (r.kind === "downloads") {
      const perPerson = new Map();
      for (const d of r.downloads) {
        const p = perPerson.get(d.user) ?? { files: 0, downloads: 0, unmanaged: false, leaver: d.leaver === true, employeeId: d.employeeId ?? null, confidential: new Map(), first: d.first, last: d.last };
        p.files++;
        p.downloads += d.count;
        if (d.managed === false) p.unmanaged = true;
        if (d.first < p.first) p.first = d.first;
        if (d.last > p.last) p.last = d.last;
        const lib = libraryFor(d.file, libraries);
        if (lib) {
          const c = p.confidential.get(lib.location) ?? { lib, files: 0, unmanaged: false };
          c.files++;
          if (d.managed === false) c.unmanaged = true;
          p.confidential.set(lib.location, c);
        }
        perPerson.set(d.user, p);
      }
      for (const [person, p] of perPerson) {
        const who = { person, employeeId: p.employeeId, leaver: p.leaver, first: p.first, last: p.last };
        if (p.leaver)
          add({ ...base, ...who, kind: "leaver-download", key: person, severity: "high", title: "Someone who has left downloaded files",
            detail: `${p.files} file${p.files === 1 ? "" : "s"} downloaded by an account HR lists as having left.`,
            fix: "Disable the account, revoke its sessions and check what was taken. Consider recording a possible breach." });
        if (p.files >= t.massDownloads)
          add({ ...base, ...who, kind: "mass-download", key: person, severity: "high", title: "Mass download",
            detail: `${p.files} files downloaded in the period (threshold ${t.massDownloads}).`,
            fix: "Ask the person and their manager whether this was expected. If not, revoke sessions and review the files." });
        for (const [location, c] of p.confidential)
          add({ ...base, ...who, kind: "confidential-download", key: person + ":" + location, severity: c.unmanaged || p.leaver ? "high" : "medium",
            title: "Confidential files downloaded" + (c.unmanaged ? " to a device the company does not manage" : ""),
            detail: `${c.files} file${c.files === 1 ? "" : "s"} from ${location}, which holds ${c.lib.categories.join(", ") || c.lib.level} data.`, library: location,
            fix: p.leaver ? "Disable the account and revoke its sessions; this person has left." : c.unmanaged ? "Block downloads from unmanaged devices (SharePoint access control, or Conditional Access app control) and confirm the files were deleted." : "Confirm the person needs this library; remove access if not." });
      }
    }
    if (r.kind === "reads") {
      for (const x of r.reads) {
        const table = tables.get(r.source + "\u0000" + x.table.toLowerCase());
        if (!table || x.rows < t.bulkRows) continue;
        const isService = service.has(x.role.toLowerCase());
        if (isService) continue;
        add({ ...base, kind: "bulk-read", key: x.role + ":" + x.table, severity: "medium", account: x.role,
          title: "Bulk read of a sensitive table by a personal login",
          detail: `${x.role} read ${x.rows.toLocaleString("en")} rows from ${x.table} (${table.categories?.join(", ") || table.level}) since the previous check.`, table: x.table,
          fix: "Confirm why. If this login belongs to an application, add it to the service logins list for this database." });
      }
    }
  }
  const rank = { high: 0, medium: 1, low: 2 };
  return findings.sort((a, b) => rank[a.severity] - rank[b.severity] || String(b.last ?? b.observedAt).localeCompare(String(a.last ?? a.observedAt)));
}

export async function activityOverview(organization, env = process.env) {
  const q = (sql) => scopedQuery("assessment", organization, sql, [organization]).then((r) => r.rows);
  const [reports, classifications, mappings] = await Promise.all([
    q(`SELECT DISTINCT ON (source, kind) report FROM activity_reports WHERE organization_id=$1 ORDER BY source, kind, observed_at DESC`),
    q(`SELECT DISTINCT ON (source) system, source, report FROM data_classifications WHERE organization_id=$1 ORDER BY source, observed_at DESC`),
    q(`SELECT source, mapping FROM connection_mappings WHERE organization_id=$1 AND source LIKE 'service-logins:%'`),
  ]);
  const serviceRoles = mappings.flatMap((m) => (Array.isArray(m.mapping.roles) ? m.mapping.roles : []));
  const list = reports.map((r) => r.report);
  return {
    thresholds: thresholds(env),
    sources: list.map((r) => ({ source: r.source, kind: r.kind, observedAt: r.observedAt, window: r.window ?? null, coverage: r.coverage, errors: r.errors, summary: r.summary })),
    findings: activityFindings({ reports: list, classifications, serviceRoles }, env),
  };
}
