import { createHash } from "node:crypto";
import { organizationTransaction, scopedQuery } from "./store.mjs";
import { verifySharingFixes } from "./access-removals.mjs";

// Stores a validated Microsoft 365 sharing review from a relay or a direct connection.
export async function storeSharingReview(relay, report) {
  const payload = JSON.stringify(report);
  const id = createHash("sha256").update(payload).digest("hex");
  const verification = await organizationTransaction("assessment", relay.organization_id, async (db) => {
    const inserted = await db.query(
      `INSERT INTO sharing_reviews(organization_id,id,source,observed_at,submitted_by,report)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [relay.organization_id, id, report.source, report.observedAt, relay.name, payload],
    );
    return inserted.rowCount && relay.source !== null ? verifySharingFixes(relay.organization_id, id, report, db) : { verified: 0, reopened: 0 };
  });
  return { id, ...verification };
}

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
