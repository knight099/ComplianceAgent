import { scopedQuery } from "./store.mjs";
import { format, levels } from "./classifier.mjs";
import { environmentOf } from "./environment.mjs";

export function validateClassification(r) {
  const fail = (m) => { throw Error("Invalid classification report: " + m); };
  if (r?.format !== format || !["postgres", "m365", "mysql", "sqlserver", "snowflake"].includes(r.system)) fail("format");
  if (typeof r.source !== "string" || !r.source || r.source.length > 200) fail("source");
  if (!Number.isFinite(Date.parse(r.observedAt))) fail("observedAt");
  if (!Array.isArray(r.entries) || r.entries.length > 20000 || !Array.isArray(r.errors)) fail("entries");
  for (const e of r.entries) {
    if (!["table", "library"].includes(e.kind) || typeof e.location !== "string" || !levels.includes(e.level) || !Array.isArray(e.categories)) fail("entry");
    // Reports carry categories and ratios only: refuse anything that looks like sampled values.
    if (JSON.stringify(e).length > 20000 || "values" in e || "samples" in e) fail("entries must not contain values");
  }
  return r;
}

// Latest report per source, plus sensitive tables that no access review policy covers.
export async function classificationOverview(org) {
  const q = (sql) => scopedQuery("assessment", org, sql, [org]).then((r) => r.rows);
  const [reports, reviewed] = await Promise.all([
    q(`SELECT DISTINCT ON (source) id, system, source, observed_at, report FROM data_classifications
       WHERE organization_id=$1 ORDER BY source, observed_at DESC`),
    q(`SELECT DISTINCT r.source, (row->'resource'->>0) || '.' || (row->'resource'->>1) AS location
       FROM access_reviews r, jsonb_array_elements(r.report->'rows') row WHERE r.organization_id=$1`),
  ]);
  const covered = new Set(reviewed.map((r) => r.source + "\u0000" + r.location));
  return reports.map((r) => {
    // A source named for a test or backup system puts all of its locations there.
    const sourceEnv = environmentOf(r.source);
    const entries = r.report.entries.map((e) => ({
      ...e,
      environment: sourceEnv !== "production" ? sourceEnv : environmentOf(e.location),
      reviewed: r.system === "postgres" ? covered.has(r.source + "\u0000" + e.location) : null,
      // Confirmed: at least one category is validated and confirmed by context (high tier).
      // Otherwise the location is a candidate that needs a person to review it.
      confidence: e.kind === "table" && (e.columns ?? []).some((c) => c.categories.some((x) => x.tier === "high")) ? "confirmed" : "needs review",
    }));
    return {
      id: r.id, system: r.system, source: r.source, observedAt: r.report.observedAt, coverage: r.report.coverage, errors: r.report.errors,
      counts: Object.fromEntries(levels.map((l) => [l, entries.filter((e) => e.level === l).length])),
      ruleset: r.report.ruleset ?? null,
      protection: r.report.protection ?? null,
      // Sensitive tables whose sensitive columns anyone who can read the table sees in clear.
      exposed: entries.filter((e) => e.level !== "none" && e.protection?.unprotectedColumns?.length).map((e) => e.location),
      // Headline counts are production locations only; test, backup and archive copies are counted beside them.
      confirmed: entries.filter((e) => e.level !== "none" && e.environment === "production" && e.confidence === "confirmed").length,
      needsReview: entries.filter((e) => e.level !== "none" && e.environment === "production" && e.confidence !== "confirmed").length,
      byEnvironment: Object.fromEntries(["production", "test", "backup", "archive"].map((env) =>
        [env, entries.filter((e) => e.level !== "none" && e.environment === env).length])),
      unreviewedSensitive: entries.filter((e) => e.reviewed === false && ["restricted", "personal", "financial"].includes(e.level)).map((e) => e.location),
      entries: entries.filter((e) => e.level !== "none"),
    };
  });
}
