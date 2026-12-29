// Read-only Microsoft 365 sharing review.
// Finds SharePoint and OneDrive files shared with "Anyone with the link" and, optionally,
// reads those files on the relay to detect personal data. Only categories and counts are
// reported; file contents and matched values stay on the relay.
// Graph application permissions: Sites.Read.All and Files.Read.All (User.Read.All for OneDrive).
import { maskPersonalData } from "../../lib/agent/privacy-guard.mjs";
import { officeText } from "../../lib/office-text.mjs";

const graph = "https://graph.microsoft.com";
export const format = "complyos.sharing-review/v1";
const textTypes = /\.(txt|csv|tsv|md|json|xml|log|html?)$/i;
const officeTypes = /\.(docx|xlsx|pptx|odt|ods|odp)$/i;
const downloadHost = /\.(sharepoint\.com|sharepoint\.us|sharepoint\.cn|sharepoint-df\.com)$/i;

export function personalData(text) {
  const { categories } = maskPersonalData(text, { env: {} });
  delete categories.identifier;
  return categories;
}

// Microsoft Graph helpers shared by the sharing review and library classification.
export function graphClient(token, send = fetch) {
  const auth = { Authorization: "Bearer " + token };
  async function get(url) {
    const res = await send(url, { headers: auth, redirect: "error", signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw Error("Graph " + new URL(url).pathname.split("/").slice(2, 4).join("/") + " failed with HTTP " + res.status);
    return res.json();
  }
  async function* pages(path) {
    let url = new URL(graph + path);
    const seen = new Set();
    while (url) {
      if (url.origin !== graph || seen.has(url.href) || seen.size > 10000) throw Error("Invalid Graph continuation");
      seen.add(url.href);
      const page = await get(url);
      if (!Array.isArray(page.value)) throw Error("Invalid Graph page");
      yield* page.value;
      url = page["@odata.nextLink"] ? new URL(page["@odata.nextLink"]) : null;
    }
  }
  async function download(driveId, itemId) {
    const res = await send(new URL(`${graph}/v1.0/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}/content`), {
      headers: auth, redirect: "manual", signal: AbortSignal.timeout(60000),
    });
    let body = res;
    if (res.status === 302 || res.status === 301) {
      const target = new URL(res.headers.get("location"));
      if (target.protocol !== "https:" || !downloadHost.test(target.hostname)) throw Error("Unexpected download host");
      body = await send(target, { redirect: "error", signal: AbortSignal.timeout(60000) }); // pre-authenticated URL, no token
    }
    if (!body.ok) throw Error("Download failed with HTTP " + body.status);
    return Buffer.from(await body.arrayBuffer());
  }
  return { get, pages, download };
}

export async function scanSharing({ token, tenant, includeOneDrive = false, inspect = true, maxFiles = 50000, maxBytes = 20 * 1024 * 1024 }, send = fetch) {
  if (!token) throw Error("Configure M365_ACCESS_TOKEN");
  if (!/^[\w.-]{1,100}$/.test(tenant ?? "")) throw Error("Set M365_TENANT to the tenant ID or domain");
  const errors = [];
  const coverage = { sites: false, drives: true, items: true, permissions: true, oneDrive: includeOneDrive ? false : null, content: inspect };
  const { get, pages, download } = graphClient(token, send);

  const drives = [];
  try {
    for await (const site of pages("/v1.0/sites/getAllSites?$select=id,displayName,webUrl&$top=200")) {
      try {
        for await (const d of pages(`/v1.0/sites/${encodeURIComponent(site.id)}/drives?$select=id,name,driveType`))
          drives.push({ id: d.id, name: d.name, site: site.displayName ?? site.webUrl ?? "site" });
      } catch (e) {
        coverage.drives = false;
        errors.push(e.message);
      }
    }
    coverage.sites = true;
  } catch (e) {
    errors.push(e.message);
  }
  if (includeOneDrive) {
    try {
      for await (const u of pages("/v1.0/users?$select=id&$top=999")) {
        try {
          const d = await get(new URL(`${graph}/v1.0/users/${encodeURIComponent(u.id)}/drive?$select=id,name,driveType`));
          drives.push({ id: d.id, name: "OneDrive", site: "OneDrive" });
        } catch {
          // Users without a provisioned OneDrive return 404; not a coverage gap.
        }
      }
      coverage.oneDrive = true;
    } catch (e) {
      errors.push(e.message);
    }
  }

  const findings = [];
  const stats = { drives: drives.length, files: 0, shared: 0, anyoneLinks: 0, organizationLinks: 0, inspected: 0, notInspected: 0 };
  let truncated = false;
  for (const drive of drives) {
    try {
      for await (const item of pages(`/v1.0/drives/${encodeURIComponent(drive.id)}/root/delta?$select=id,name,file,shared,size,webUrl,deleted`)) {
        if (!item.file || item.deleted) continue;
        if (++stats.files > maxFiles) { truncated = true; break; }
        if (!item.shared) continue;
        stats.shared++;
        let links;
        try {
          links = [];
          for await (const p of pages(`/v1.0/drives/${encodeURIComponent(drive.id)}/items/${encodeURIComponent(item.id)}/permissions`))
            if (p.link?.scope) links.push({ id: p.id, scope: p.link.scope, type: p.link.type ?? "view", expires: p.expirationDateTime ?? null });
        } catch (e) {
          coverage.permissions = false;
          errors.push(e.message);
          continue;
        }
        const anyone = links.filter((l) => l.scope === "anonymous");
        stats.organizationLinks += links.filter((l) => l.scope === "organization").length;
        if (!anyone.length) continue;
        stats.anyoneLinks += anyone.length;
        let categories = null;
        let reason = null;
        const supported = textTypes.test(item.name) || officeTypes.test(item.name);
        if (!inspect) reason = "content inspection turned off";
        else if (!supported) reason = "file type not inspected";
        else if ((item.size ?? 0) > maxBytes) reason = "file too large";
        else {
          try {
            const raw = await download(drive.id, item.id);
            const text = officeTypes.test(item.name) ? officeText(raw) : raw.toString("utf8");
            categories = personalData(text);
            stats.inspected++;
          } catch (e) {
            reason = "could not read: " + e.message.slice(0, 120);
          }
        }
        if (!categories) stats.notInspected++;
        findings.push({
          driveId: drive.id, itemId: item.id, site: drive.site, library: drive.name, name: item.name, webUrl: item.webUrl,
          links: anyone, categories, reason,
          decision: categories === null ? "PUBLIC_NOT_INSPECTED" : Object.keys(categories).length ? "PUBLIC_WITH_PERSONAL_DATA" : "PUBLIC_NO_PERSONAL_DATA_FOUND",
        });
      }
    } catch (e) {
      coverage.items = false;
      errors.push(drive.site + "/" + drive.name + ": " + e.message);
    }
  }
  const count = (d) => findings.filter((f) => f.decision === d).length;
  return {
    format, system: "m365", source: "m365:" + tenant, observedAt: new Date().toISOString(),
    coverage: { ...coverage, complete: !truncated && coverage.sites && coverage.drives && coverage.items && coverage.permissions },
    errors: errors.slice(0, 50).map((e) => e.slice(0, 500)), stats,
    summary: { public: findings.length, withPersonalData: count("PUBLIC_WITH_PERSONAL_DATA"), notInspected: count("PUBLIC_NOT_INSPECTED") },
    findings,
  };
}

export function validateSharingReport(r) {
  const fail = (m) => { throw Error("Invalid sharing report: " + m); };
  if (r?.format !== format || r.system !== "m365") fail("format");
  if (typeof r.source !== "string" || !/^m365:[\w.-]{1,100}$/.test(r.source)) fail("source");
  if (!Number.isFinite(Date.parse(r.observedAt))) fail("observedAt");
  if (!r.coverage || typeof r.coverage !== "object") fail("coverage");
  if (!Array.isArray(r.errors) || !Array.isArray(r.findings) || r.findings.length > 100000) fail("lists");
  const decisions = ["PUBLIC_WITH_PERSONAL_DATA", "PUBLIC_NOT_INSPECTED", "PUBLIC_NO_PERSONAL_DATA_FOUND"];
  for (const f of r.findings) {
    if (typeof f.driveId !== "string" || typeof f.itemId !== "string" || !decisions.includes(f.decision)) fail("finding");
    if (!Array.isArray(f.links) || !f.links.every((l) => typeof l.id === "string" && l.scope === "anonymous")) fail("links");
    if (f.categories !== null && (typeof f.categories !== "object" || !Object.values(f.categories).every(Number.isInteger))) fail("categories");
  }
  return r;
}

// Classifies document libraries by sampling files in each (read on the relay, counts only).
export async function classifyLibraries({ token, tenant, filesPerLibrary = 50, maxBytes = 10 * 1024 * 1024, includeOneDrive = false }, send = fetch) {
  if (!token) throw Error("Configure M365_ACCESS_TOKEN");
  if (!/^[\w.-]{1,100}$/.test(tenant ?? "")) throw Error("Set M365_TENANT to the tenant ID or domain");
  const { levelFor, format: classificationFormat } = await import("../../lib/classifier.mjs");
  const { get, pages, download } = graphClient(token, send);
  const errors = [];
  const drives = [];
  let complete = true;
  try {
    for await (const site of pages("/v1.0/sites/getAllSites?$select=id,displayName,webUrl&$top=200"))
      for await (const d of pages(`/v1.0/sites/${encodeURIComponent(site.id)}/drives?$select=id,name,webUrl`))
        drives.push({ id: d.id, location: (site.displayName ?? "site") + " / " + d.name, url: typeof d.webUrl === "string" ? d.webUrl : undefined });
    if (includeOneDrive)
      for await (const u of pages("/v1.0/users?$select=id&$top=999")) {
        try {
          const d = await get(new URL(`${graph}/v1.0/users/${encodeURIComponent(u.id)}/drive?$select=id,webUrl`));
          drives.push({ id: d.id, location: "OneDrive " + u.id.slice(0, 8), url: typeof d.webUrl === "string" ? d.webUrl : undefined });
        } catch {}
      }
  } catch (e) {
    complete = false;
    errors.push(e.message);
  }
  const entries = [];
  for (const drive of drives) {
    const counts = {};
    let inspected = 0, files = 0;
    try {
      for await (const item of pages(`/v1.0/drives/${encodeURIComponent(drive.id)}/root/delta?$select=id,name,file,size,deleted`)) {
        if (!item.file || item.deleted) continue;
        files++;
        if (inspected >= filesPerLibrary || (item.size ?? 0) > maxBytes || !(textTypes.test(item.name) || officeTypes.test(item.name))) continue;
        try {
          const raw = await download(drive.id, item.id);
          const text = officeTypes.test(item.name) ? officeText(raw) : raw.toString("utf8");
          inspected++;
          for (const c of Object.keys(personalData(text))) counts[c] = (counts[c] ?? 0) + 1;
        } catch {}
      }
    } catch (e) {
      complete = false;
      errors.push(drive.location + ": " + e.message);
      continue;
    }
    const map = { email: "email", phone: "phone", aadhaar: "aadhaar", pan: "pan", ssn: "ssn", card: "card", iban: "bank account", "account number": "bank account",
      "private key": "secret", "aws key": "secret", token: "secret", "secret value": "secret", "connection secret": "secret", "bearer token": "secret" };
    const categories = [...new Set(Object.keys(counts).map((c) => map[c]).filter(Boolean))];
    // The library's web address lets file activity (downloads) be matched to it later.
    entries.push({ kind: "library", location: drive.location, ...(drive.url ? { url: drive.url } : {}), files, inspected, level: levelFor(categories), categories,
      filesWith: Object.fromEntries(Object.entries(counts).filter(([c]) => map[c]).map(([c, n]) => [map[c], n])) });
  }
  return { format: classificationFormat, system: "m365", source: "m365:" + tenant, observedAt: new Date().toISOString(),
    coverage: { complete, sampled: true, libraries: entries.length }, errors: errors.slice(0, 50), entries };
}
