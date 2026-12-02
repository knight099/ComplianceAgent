// Coverage with a denominator: "scanned X of an estimated Y systems". The estimate is the union of
// every system ComplyOS knows exists, from any direction:
//   - laptops enrolled in ComplyOS, laptops listed by ManageEngine, Jamf or CrowdStrike, and
//     laptops that ever sent evidence;
//   - data systems with a relay credential, systems assigned to a team, and systems that ever reported.
// A system counts as covered only with evidence inside the freshness window. A system that is known
// but silent counts against coverage; it never disappears from the denominator.
//
// Canaries: the customer plants a test value in a known place and registers the place and kind
// here (never the value). The next scan of that place must find it, or the scanner has a blind spot.
import { organizationTransaction, scopedQuery } from "./store.mjs";
import { classificationOverview } from "./data-classification.mjs";
import { latestDeviceScans } from "./device-scans.mjs";

export const windows = { laptopPostureDays: 7, laptopScanDays: 30, systemDays: 7 };
const POSTURE = "('windows-posture/2','macos-posture/1','manageengine/1','jamf/1')";
const MANAGED = "('manageengine/1','jamf/1','crowdstrike/1')";
const q = (role, org, sql, params = []) => scopedQuery(role, org, sql, [org, ...params]).then((r) => r.rows);

// only: a Set of sources the viewer may see (team members), or null for everything.
export async function coverage(org, now = new Date(), only = null) {
  const ago = (days) => new Date(now.getTime() - days * 864e5);
  const [enrolled, managed, posture, scans, relays, owned, reported] = await Promise.all([
    q("assessment", org, "SELECT device FROM device_keys WHERE organization_id=$1 AND revoked_at IS NULL"),
    q("evidence", org, `SELECT DISTINCT observation->>'source' AS device FROM collected_evidence WHERE organization_id=$1 AND observation->>'collector' IN ${MANAGED}`),
    q("evidence", org, `SELECT observation->>'source' AS device, max((observation->>'observed')::timestamptz) AS at FROM collected_evidence
      WHERE organization_id=$1 AND observation->>'collector' IN ${POSTURE} GROUP BY 1`),
    q("evidence", org, `SELECT observation->>'source' AS device, max((observation->>'observed')::timestamptz) AS at FROM collected_evidence
      WHERE organization_id=$1 AND observation->>'collector'='content-scan/1' GROUP BY 1`),
    scopedQuery("assessment", org, "SELECT DISTINCT source FROM public.org_identities() WHERE kind='relay' AND source IS NOT NULL AND revoked_at IS NULL", []).then((r) => r.rows),
    q("assessment", org, "SELECT source FROM source_teams WHERE organization_id=$1"),
    q("assessment", org, `SELECT source, max(at) AS at FROM (
        SELECT source, observed_at AS at FROM access_reviews WHERE organization_id=$1
        UNION ALL SELECT source, observed_at FROM leaver_access_reports WHERE organization_id=$1
        UNION ALL SELECT source, observed_at FROM sharing_reviews WHERE organization_id=$1
        UNION ALL SELECT source, observed_at FROM data_classifications WHERE organization_id=$1) x GROUP BY source`),
  ]);
  const laptops = new Set([...enrolled, ...managed, ...posture, ...scans].map((r) => r.device));
  const fresh = (rows, days) => new Set(rows.filter((r) => r.at && new Date(r.at) >= ago(days)).map((r) => r.device ?? r.source));
  const postureFresh = fresh(posture, windows.laptopPostureDays);
  const scanFresh = fresh(scans, windows.laptopScanDays);
  // Endpoint-manager sources are counted through their laptops, not as data systems.
  const managers = new Set((await q("evidence", org, `SELECT DISTINCT observation->>'via' AS source FROM collected_evidence WHERE organization_id=$1 AND observation->>'collector' IN ${MANAGED}`)).map((r) => r.source));
  const systems = new Set([...relays, ...reported].map((r) => r.source).concat(owned.map((r) => r.source).filter((s) => !laptops.has(s))));
  for (const m of managers) systems.delete(m);
  for (const l of laptops) systems.delete(l);
  const systemFresh = fresh(reported, windows.systemDays);
  const seen = (name) => only === null || only.has(name);
  for (const l of [...laptops]) if (!seen(l)) laptops.delete(l);
  for (const x of [...systems]) if (!seen(x)) systems.delete(x);
  const list = (set, ok) => [...set].sort().map((name) => ({ name, covered: ok.has(name) }));
  const laptopRows = [...laptops].sort().map((name) => ({ name, posture: postureFresh.has(name), scanned: scanFresh.has(name) }));
  const systemRows = list(systems, systemFresh);
  const covered = laptopRows.filter((l) => l.posture).length + systemRows.filter((s) => s.covered).length;
  const estimated = laptopRows.length + systemRows.length;
  return {
    at: now.toISOString(), windows,
    estimated, covered,
    headline: `Scanned ${covered} of an estimated ${estimated} systems`,
    laptops: {
      estimated: laptopRows.length, posture: laptopRows.filter((l) => l.posture).length, scanned: laptopRows.filter((l) => l.scanned).length,
      from: { enrolled: enrolled.length, endpointManager: managed.length, reportedOnly: laptopRows.filter((l) => ![...enrolled, ...managed].some((r) => r.device === l.name)).length },
      notCovered: laptopRows.filter((l) => !l.posture).map((l) => l.name),
    },
    systems: { estimated: systemRows.length, covered: systemRows.filter((s) => s.covered).length, notCovered: systemRows.filter((s) => !s.covered).map((s) => s.name) },
  };
}

// ---------- canaries ----------
export class CanaryError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export async function plantCanary(operator, { kind, source, location, category }) {
  if (!["table", "library", "laptop-file"].includes(kind)) throw new CanaryError("Kind must be table, library or laptop-file");
  if (typeof source !== "string" || !source || source.length > 200) throw new CanaryError("Choose the system");
  if (typeof location !== "string" || !location.trim() || location.length > 400) throw new CanaryError("Give the location, e.g. public.customers or folder-1/hr/test.xlsx");
  if (typeof category !== "string" || !/^[a-z_]{2,40}$/.test(category)) throw new CanaryError("Give the kind of value planted, e.g. aadhaar or pan");
  const { rows } = await scopedQuery("assessment", operator.organization_id,
    "INSERT INTO canaries(organization_id,kind,source,location,category,planted_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, planted_at",
    [operator.organization_id, kind, source, location.trim(), category, operator.name]);
  return { id: rows[0].id, kind, source, location: location.trim(), category, planted_at: rows[0].planted_at };
}

export async function removeCanary(operator, id, only = null) {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw new CanaryError("Invalid canary ID");
  return organizationTransaction("assessment", operator.organization_id, async (db) => {
    const { rows } = await db.query("SELECT source FROM canaries WHERE organization_id=$1 AND id=$2 AND removed_at IS NULL FOR UPDATE", [operator.organization_id, id]);
    if (!rows.length) throw new CanaryError("Canary not found", 404);
    if (only !== null && !only.has(rows[0].source)) throw new CanaryError("That system belongs to another team", 403);
    await db.query("UPDATE canaries SET removed_at=clock_timestamp() WHERE organization_id=$1 AND id=$2", [operator.organization_id, id]);
    return { id, removed: true };
  });
}

// found: the first scan of that place after planting found the kind of value there.
// missed: a scan of that place after planting did not find it.
// waiting: no scan of that place since it was planted.
export async function canaryResults(org) {
  const canaries = await q("assessment", org,
    "SELECT id, kind, source, location, category, planted_by, planted_at FROM canaries WHERE organization_id=$1 AND removed_at IS NULL ORDER BY planted_at");
  if (!canaries.length) return [];
  const [classes, scans] = await Promise.all([classificationOverview(org), latestDeviceScans(org)]);
  return canaries.map((c) => {
    const planted = new Date(c.planted_at);
    let scan = null;
    let found = false;
    if (c.kind === "laptop-file") {
      const s = scans.find((x) => x.device === c.source);
      if (s && new Date(s.observed) >= planted) {
        scan = s.observed;
        found = s.findings.some((f) => f.file === c.location && (f.categories?.[c.category] ?? 0) > 0);
      }
    } else {
      const r = classes.find((x) => x.source === c.source);
      if (r && new Date(r.observedAt) >= planted) {
        scan = r.observedAt;
        found = r.entries.some((e) => e.location === c.location && e.categories.includes(c.category));
      }
    }
    return { ...c, planted_at: planted.toISOString(), scannedAt: scan, result: scan ? (found ? "found" : "missed") : "waiting" };
  });
}
