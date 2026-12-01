// Access history across PostgreSQL, Entra ID, AWS and GitHub, built from the stored reports.
//
// accessAt(org, { at, target?, employee?, system? }) answers "who could read X on date T": for
// each source it uses the latest report collected at or before T, and says how old that evidence
// was. A source with no report before T is listed as not covered, so silence never reads as clean.
//
// timeline(org, employee) gives a person's access as intervals: each run of equal observations
// (access / no access / unknown) for one account and target, from the first report that showed it
// to the first that showed something else, plus removal events.
import { scopedQuery } from "./store.mjs";

// Report headers only (no expansion of report bodies).
const REPORTS = `(SELECT 'postgres'::text AS system, source, id AS report_id, observed_at FROM access_reviews WHERE organization_id=$1
  UNION ALL SELECT system, source, id, observed_at FROM leaver_access_reports WHERE organization_id=$1) reps`;
const q = (org, sql, params) => scopedQuery("assessment", org, sql, [org, ...params]).then((r) => r.rows);

export async function accessAt(org, { at, target = null, employee = null, system = null }) {
  const when = new Date(at ?? Date.now());
  if (!Number.isFinite(when.getTime())) throw Error("Invalid date");
  const sources = await q(org, `
    SELECT DISTINCT ON (system, source) system, source, report_id, observed_at
    FROM ${REPORTS} WHERE observed_at <= $2 AND ($3::text IS NULL OR system=$3)
    ORDER BY system, source, observed_at DESC, report_id`, [when.toISOString(), system]);
  const known = await q(org, `SELECT DISTINCT system, source FROM ${REPORTS} WHERE ($2::text IS NULL OR system=$2)`, [system]);
  const facts = sources.length ? await q(org, `
    SELECT system, source, employee, account, target, state, paths, observed_at
    FROM access_facts WHERE organization_id=$1 AND report_id = ANY($2)
      AND state = 'access'
      AND ($3::text IS NULL OR target ILIKE '%' || $3 || '%')
      AND ($4::text IS NULL OR employee = $4)
    ORDER BY target, employee, account`, [sources.map((s) => s.report_id), target, employee]) : [];
  const covered = new Set(sources.map((s) => s.system + "\u0000" + s.source));
  return {
    at: when.toISOString(),
    access: facts.map((f) => ({ ...f, observed_at: new Date(f.observed_at).toISOString() })),
    sources: sources.map((s) => ({
      system: s.system, source: s.source, reportId: s.report_id, observedAt: new Date(s.observed_at).toISOString(),
      ageHours: Math.round((when - new Date(s.observed_at)) / 36e5),
    })),
    notCovered: known.filter((k) => !covered.has(k.system + "\u0000" + k.source)).map((k) => ({ system: k.system, source: k.source })),
  };
}

export async function timeline(org, employee) {
  if (typeof employee !== "string" || !employee) throw Error("Choose a person");
  const rows = await q(org, `
    SELECT f.system, f.source, f.account, f.target, f.state, f.observed_at, f.report_id
    FROM access_facts f WHERE f.organization_id=$1 AND f.employee=$2
    ORDER BY f.system, f.source, f.account, f.target, f.observed_at`, [employee]);
  // Reports per source (including ones where this person no longer appears), to close intervals.
  const reports = await q(org, `SELECT system, source, report_id, observed_at FROM ${REPORTS} ORDER BY system, source, observed_at, report_id`, []);
  const bySource = new Map();
  for (const r of reports) {
    const k = r.system + "\u0000" + r.source;
    if (!bySource.has(k)) bySource.set(k, []);
    bySource.get(k).push(r);
  }
  const intervals = [];
  const groups = new Map();
  for (const r of rows) {
    const k = [r.system, r.source, r.account ?? "", r.target].join("\u0000");
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  for (const list of groups.values()) {
    const seen = new Map(list.map((r) => [r.report_id, r]));
    const series = bySource.get(list[0].system + "\u0000" + list[0].source) ?? [];
    let cur = null;
    for (const rep of series) {
      if (new Date(rep.observed_at) < new Date(list[0].observed_at)) continue;
      // A later report of the same source that no longer lists this account means it is gone.
      const state = seen.get(rep.report_id)?.state ?? "not listed";
      const at = new Date(rep.observed_at).toISOString();
      if (cur && cur.state === state) {
        cur.lastSeen = at;
        continue;
      }
      if (cur) {
        cur.until = at;
        intervals.push(cur);
      }
      cur = { system: list[0].system, source: list[0].source, account: list[0].account, target: list[0].target, state, from: at, lastSeen: at, until: null };
    }
    if (cur) intervals.push(cur);
  }
  const removals = await q(org, `SELECT id, system, source, account, state, proposer, approver, created_at, decided_at, executed_at, verified_at
    FROM access_removals WHERE organization_id=$1 AND employee=$2 ORDER BY created_at`, [employee]);
  const events = removals.flatMap((r) => [
    { at: r.created_at, kind: "removal requested", system: r.system, source: r.source, account: r.account, by: r.proposer },
    r.decided_at && { at: r.decided_at, kind: r.state === "rejected" ? "removal rejected" : "removal approved", system: r.system, source: r.source, account: r.account, by: r.approver },
    r.executed_at && { at: r.executed_at, kind: "removal executed", system: r.system, source: r.source, account: r.account },
    r.verified_at && { at: r.verified_at, kind: "removal verified", system: r.system, source: r.source, account: r.account },
  ].filter(Boolean)).map((e) => ({ ...e, at: new Date(e.at).toISOString() })).sort((a, b) => a.at.localeCompare(b.at));
  return { employee, intervals: intervals.sort((a, b) => a.from.localeCompare(b.from)), events };
}
