// Microsoft 365 file downloads and sync from SharePoint and OneDrive, from the unified audit log
// through the Office 365 Management Activity API. Read-only, application permission
// ActivityFeed.Read (Office 365 Management APIs), token audience https://manage.office.com.
// Kept per person and file: how many downloads, when, and whether the device was managed (when
// Microsoft records it). File contents are never read. Which files are confidential, and who has
// left, is decided later by ComplyOS from the data map and the HR feed.
import { LIMITS, format, windowOf } from "./common.mjs";

const OPERATIONS = new Set(["FileDownloaded", "FileSyncDownloadedFull", "FileSyncDownloadedPartial", "FileCopied"]);
const BASE = "https://manage.office.com/api/v1.0";

async function call(url, token, send, method = "GET") {
  const res = await send(url, { method, headers: { Authorization: "Bearer " + token, Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(60000) });
  const body = await res.json().catch(() => null);
  return { res, body };
}

// Adds the HR employee ID from Entra ID (needs Microsoft Graph User.Read.All), so downloads can be
// matched to people who have left.
async function withEmployeeIds(list, graphToken, send, errors) {
  if (!graphToken || !list.length) return list;
  const ids = new Map();
  try {
    const { pages } = await import("./common.mjs");
    for await (const u of pages("https://graph.microsoft.com/v1.0/users?$select=userPrincipalName,employeeId&$top=999", graphToken, send))
      if (u.employeeId && u.userPrincipalName) ids.set(String(u.userPrincipalName).toLowerCase(), String(u.employeeId));
  } catch (e) {
    errors.push("employee IDs: " + (e.status === 403 ? "permission User.Read.All is missing" : e.message));
  }
  return list.map((d) => ({ ...d, employeeId: ids.get(d.user.toLowerCase()) ?? null }));
}

export async function collectM365Downloads({ token, graphToken = null, tenant, hours = 24 }, send = fetch, now = Date.now()) {
  if (!token) throw Error("Configure the Microsoft 365 access token");
  if (!/^[0-9a-f-]{36}$/i.test(tenant ?? "")) throw Error("File activity needs the Directory (tenant) ID, the GUID, not the domain");
  const window = windowOf(Math.min(hours, 24), now);
  const errors = [];
  const feed = `${BASE}/${encodeURIComponent(tenant)}/activity/feed`;
  let complete = false;
  const groups = new Map();
  let events = 0;
  try {
    // Turn the SharePoint audit feed on (once per tenant; "already enabled" is fine).
    const start = await call(new URL(`${feed}/subscriptions/start?contentType=Audit.SharePoint`), token, send, "POST");
    if (!start.res.ok && !/AF20024|already enabled/i.test(JSON.stringify(start.body ?? ""))) {
      if (start.res.status === 401 || start.res.status === 403) throw Error("permission ActivityFeed.Read (Office 365 Management APIs) is missing");
      throw Error("could not turn the audit feed on: HTTP " + start.res.status);
    }
    let next = new URL(`${feed}/subscriptions/content?contentType=Audit.SharePoint&startTime=${window.from.slice(0, 19)}&endTime=${window.to.slice(0, 19)}`);
    for (let page = 0; next && page < 100; page++) {
      const res = await send(next, { headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(60000) });
      if (!res.ok) throw Error("audit content list: HTTP " + res.status);
      const blobs = await res.json();
      for (const b of Array.isArray(blobs) ? blobs : []) {
        const uri = new URL(b.contentUri);
        if (uri.origin !== new URL(BASE).origin) continue;
        const { res: r, body } = await call(uri, token, send);
        if (!r.ok) throw Error("audit content: HTTP " + r.status);
        for (const e of Array.isArray(body) ? body : []) {
          if (!OPERATIONS.has(e.Operation)) continue;
          events++;
          const file = String(e.ObjectId ?? "").slice(0, 1000);
          const key = e.UserId + "\u0000" + file;
          let g = groups.get(key);
          if (!g) {
            if (groups.size >= LIMITS.downloads) continue;
            groups.set(key, g = { user: String(e.UserId ?? "").slice(0, 200), file, name: String(e.SourceFileName ?? "").slice(0, 300), site: String(e.SiteUrl ?? "").slice(0, 500),
              operation: e.Operation, count: 0, first: e.CreationTime, last: e.CreationTime,
              managed: typeof e.IsManagedDevice === "boolean" ? e.IsManagedDevice : null, device: e.DeviceDisplayName ? String(e.DeviceDisplayName).slice(0, 120) : null });
          }
          g.count++;
          if (e.CreationTime < g.first) g.first = e.CreationTime;
          if (e.CreationTime > g.last) g.last = e.CreationTime;
          if (e.IsManagedDevice === false) g.managed = false;
        }
      }
      const link = res.headers.get("NextPageUri");
      next = link && new URL(link).origin === new URL(BASE).origin ? new URL(link) : null;
    }
    complete = true;
  } catch (e) {
    errors.push("downloads: " + e.message);
  }
  return {
    format, system: "m365", kind: "downloads", source: "m365:" + tenant, observedAt: new Date(now).toISOString(), window,
    coverage: { downloads: complete, complete }, errors,
    summary: { downloads: events, files: groups.size, people: new Set([...groups.values()].map((g) => g.user)).size },
    downloads: await withEmployeeIds([...groups.values()], graphToken, send, errors),
  };
}
