// Personal data breach register and impact estimate.
//
// DPDP Rules 2025, rule 7 (to be confirmed by counsel before customer use): on becoming aware of a
// breach, intimate each affected Data Principal and the Data Protection Board without delay, and
// give the Board a detailed report within 72 hours. ComplyOS records the dates and runs the clock;
// it does not send the notices.
//
// impactEstimate(org, systems) answers "how many records could this touch?" from evidence already
// collected: rows holding confirmed identifiers in each sensitive table (with the 95% interval),
// distinct identifiers on laptops, and public files with personal data. Production data only;
// test, backup and archive copies are listed separately. Counts only, never values.
import { organizationTransaction, scopedQuery } from "./store.mjs";
import { classificationOverview } from "./data-classification.mjs";
import { latestDeviceScans } from "./device-scans.mjs";
import { latestSharingReviews } from "./sharing-reviews.mjs";

export const BOARD_HOURS = 72;

export class BreachError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const when = (v, name) => {
  if (v === undefined || v === null || v === "") return null;
  const d = new Date(v);
  if (!Number.isFinite(d.getTime())) throw new BreachError("Invalid " + name);
  if (d.getTime() > Date.now() + 5 * 60000) throw new BreachError(name + " is in the future");
  return d;
};

export function breachState(b, now = new Date()) {
  const deadline = new Date(new Date(b.discovered_at).getTime() + BOARD_HOURS * 3600e3);
  const board = b.board_notified_at
    ? (new Date(b.board_notified_at) <= deadline ? "reported in time" : "reported late")
    : now > deadline ? "overdue" : "due";
  return { deadline: deadline.toISOString(), board, hoursLeft: b.board_notified_at ? null : Math.round((deadline - now) / 36e5) };
}

export async function recordBreach(operator, { title, description = "", systems = [], discoveredAt }) {
  if (typeof title !== "string" || !title.trim() || title.length > 200) throw new BreachError("Give the breach a short title");
  if (typeof description !== "string" || description.length > 4000) throw new BreachError("Description is too long");
  if (!Array.isArray(systems) || systems.length > 100 || !systems.every((s) => typeof s === "string" && s && s.length <= 200)) throw new BreachError("List the affected systems");
  const discovered = when(discoveredAt, "discovery time");
  if (!discovered) throw new BreachError("Give the time the breach was discovered");
  const { rows } = await scopedQuery("assessment", operator.organization_id,
    `INSERT INTO breaches(organization_id,title,description,systems,discovered_at,recorded_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [operator.organization_id, title.trim(), description, systems, discovered.toISOString(), operator.name]);
  return { ...rows[0], ...breachState(rows[0]) };
}

// op: board_notified | principals_notified | close, with the time it happened.
export async function updateBreach(operator, { id, op, at }) {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw new BreachError("Invalid breach ID");
  const column = { board_notified: "board_notified_at", principals_notified: "principals_notified_at", close: "closed_at" }[op];
  if (!column) throw new BreachError("Unknown operation");
  const time = when(at ?? new Date().toISOString(), "time");
  return organizationTransaction("assessment", operator.organization_id, async (db) => {
    const { rows } = await db.query("SELECT * FROM breaches WHERE organization_id=$1 AND id=$2 FOR UPDATE", [operator.organization_id, id]);
    if (!rows.length) throw new BreachError("Breach not found", 404);
    if (rows[0][column]) throw new BreachError("Already recorded", 409);
    if (time < new Date(rows[0].discovered_at)) throw new BreachError("That is before the breach was discovered");
    const { rows: out } = await db.query(`UPDATE breaches SET ${column}=$3, updated_by=$4 WHERE organization_id=$1 AND id=$2 RETURNING *`,
      [operator.organization_id, id, time.toISOString(), operator.name]);
    return { ...out[0], ...breachState(out[0]) };
  });
}

export async function listBreaches(org, now = new Date()) {
  const { rows } = await scopedQuery("assessment", org, "SELECT * FROM breaches WHERE organization_id=$1 ORDER BY discovered_at DESC LIMIT 500", [org]);
  return rows.map((b) => ({ ...b, ...breachState(b, now) }));
}

const add = (a, b) => ({ estimate: a.estimate + b.estimate, low: a.low + b.low, high: a.high + b.high, exact: a.exact && b.exact });
const zero = () => ({ estimate: 0, low: 0, high: 0, exact: true });

// systems: sources (database sources, laptop names, Microsoft 365 sources), or null for every system.
export async function impactEstimate(org, systems = null) {
  const pick = (s) => systems === null || systems.includes(s);
  const [classes, laptops, sharing] = await Promise.all([classificationOverview(org), latestDeviceScans(org), latestSharingReviews(org)]);
  const out = [];
  for (const c of classes.filter((x) => pick(x.source))) {
    const tables = c.entries.filter((e) => e.volume && ["restricted", "personal", "financial"].includes(e.level));
    const prod = tables.filter((e) => e.environment === "production");
    const other = tables.filter((e) => e.environment !== "production");
    out.push({
      system: c.source, kind: "database", observedAt: c.observedAt,
      rows: prod.reduce((n, e) => add(n, e.volume.confirmed), zero()),
      candidateRows: prod.reduce((n, e) => add(n, e.volume.candidates), zero()),
      locations: prod.map((e) => ({ location: e.location, categories: e.categories, rows: e.volume.confirmed, inClear: e.protection?.unprotectedColumns ?? null })),
      otherCopies: other.map((e) => ({ location: e.location, environment: e.environment, rows: e.volume.confirmed })),
      unit: "rows with at least one confirmed identifier (not people)",
    });
  }
  for (const l of laptops.filter((x) => pick(x.device))) {
    out.push({
      system: l.device, kind: "laptop", observedAt: l.observed,
      distinct: l.distinct ?? null, totals: l.totals, files: l.stats.with_findings ?? 0,
      unit: l.distinct ? "distinct identifiers in production files" : "identifier matches (no distinct count on this scan)",
    });
  }
  for (const r of sharing.filter((x) => pick(x.source))) {
    out.push({ system: r.source, kind: "files", observedAt: r.observedAt, publicFilesWithPersonalData: r.summary?.withPersonalData ?? 0, unit: "public files with personal data" });
  }
  const notCollected = (systems ?? []).filter((s) => !out.some((o) => o.system === s));
  return { systems: out, notCollected, rows: out.filter((o) => o.kind === "database").reduce((n, o) => add(n, o.rows), zero()) };
}
