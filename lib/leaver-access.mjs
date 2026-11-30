import { scopedQuery } from "./store.mjs";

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
