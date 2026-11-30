import { scopedQuery } from "./store.mjs";

// Latest sharing review per tenant, each finding with the state of its fix.
export async function latestSharingReviews(organization) {
  const [{ rows: reviews }, { rows: fixes }] = await Promise.all([
    scopedQuery("assessment", organization,
      `SELECT DISTINCT ON (source) id, source, observed_at, report FROM sharing_reviews
       WHERE organization_id=$1 ORDER BY source, observed_at DESC, id`, [organization]),
    scopedQuery("assessment", organization,
      `SELECT DISTINCT ON (source, account) id, source, account, state, proposer, approver, receipt, target, updated_at
       FROM access_removals WHERE organization_id=$1 AND system='m365' ORDER BY source, account, created_at DESC`, [organization]),
  ]);
  const fixFor = new Map(fixes.map((f) => [f.source + "\u0000" + f.account, f]));
  return reviews.map((r) => ({
    id: r.id, source: r.source, observedAt: r.report.observedAt, coverage: r.report.coverage, stats: r.report.stats,
    summary: r.report.summary, errors: r.report.errors,
    findings: r.report.findings.map((f) => ({ ...f, fix: fixFor.get(r.source + "\u0000" + f.driveId + "/" + f.itemId) ?? null })),
    verifiedFixes: fixes.filter((f) => f.source === r.source && f.state === "verified"),
  }));
}
