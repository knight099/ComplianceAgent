import { createHash } from "node:crypto";
import { organizationTransaction, scopedQuery } from "./store.mjs";
import { verifyRemovals } from "./access-removals.mjs";

// Stores a validated report from a relay or a direct connection and lets a source-bound reader decide executed removals.
export async function storeLeaverReport(relay, report) {
  const payload = JSON.stringify(report);
  const id = createHash("sha256").update(payload).digest("hex");
  const verification = await organizationTransaction("assessment", relay.organization_id, async (db) => {
    const inserted = await db.query(
      `INSERT INTO leaver_access_reports(organization_id,id,system,source,observed_at,submitted_by,report)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
      [relay.organization_id, id, report.system, report.source, report.observedAt, relay.name, payload],
    );
    // A new, independent report decides any executed removals for this source.
    // Only a reader bound to this source can decide removals (the shared installation token cannot).
    return inserted.rowCount && relay.source !== null ? verifyRemovals(relay.organization_id, id, report, db) : { verified: 0, reopened: 0 };
  });
  return { id, ...verification };
}

// Latest report per system and source, for the caller's organization.
export async function latestLeaverReports(organization) {
  const { rows } = await scopedQuery(
    "assessment",
    organization,
    `SELECT DISTINCT ON (system, source) id, system, source, observed_at, submitted_by, report
     FROM leaver_access_reports WHERE organization_id=$1
     ORDER BY system, source, observed_at DESC, id`,
    [organization],
  );
  return rows;
}

// What other systems say about one employee, from the latest reports.
export async function otherSystemAccess(organization, employeeId) {
  return (await latestLeaverReports(organization)).flatMap((r) =>
    r.report.results
      .filter((x) => x.employeeId === employeeId)
      .map((x) => ({
        system: r.system,
        source: r.source,
        observedAt: r.report.observedAt,
        decision: x.decision,
        account: x.account ?? null,
        paths: x.paths ?? [],
        reason: x.reason ?? null,
      })),
  );
}
