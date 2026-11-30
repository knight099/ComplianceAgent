// Reconstruct episodes from immutable receipts in collection order. A late upload
// and a retry therefore have the same effect as collecting the evidence in order.
export const episodes = `
WITH observations AS (
  SELECT r.source, r.report->'policy'->>'id' AS policy_id, row->>'employeeId' AS employee,
    row->>'databaseRole' AS account, row->'resource' AS resource, r.observed_at, r.id,
    row->>'outcome' = 'EXCESS_ACCESS' AS excess,
    row->>'outcome' = 'AS_EXPECTED' AND row->>'observed' = 'none'
      AND pg->>'coverage' = 'observed' AND pg->>'observedAt' = r.report->>'observedAt' AS verified
  FROM access_reviews r
  CROSS JOIN LATERAL jsonb_array_elements(r.report->'rows') AS items(row)
  CROSS JOIN LATERAL jsonb_array_elements(row->'evidence'->'observations') AS facts(pg)
  WHERE r.organization_id=$1 AND r.observed_at <= statement_timestamp()
    AND pg->>'kind' = 'postgres.catalog-select'
), instants AS (
  SELECT source, policy_id, employee, account, resource, observed_at,
    min(id) FILTER (WHERE excess) AS finding, count(*) FILTER (WHERE excess) AS findings,
    CASE WHEN bool_and(coalesce(verified,false)) THEN min(id) END AS verification
  FROM observations GROUP BY source, policy_id, employee, account, resource, observed_at
), boundaries AS (
  SELECT *, count(verification) OVER (
    PARTITION BY source, policy_id, employee, account, resource ORDER BY observed_at
    ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
  ) AS episode
  FROM instants
), summaries AS (
SELECT source, policy_id, employee, account, resource, episode,
  min(observed_at) FILTER (WHERE finding IS NOT NULL) AS opened_at,
  (array_agg(finding ORDER BY observed_at) FILTER (WHERE finding IS NOT NULL))[1] AS opening_review,
  max(observed_at) FILTER (WHERE finding IS NOT NULL) AS last_excess_at,
  sum(findings)::integer AS findings, max(verification) AS verification_review,
  max(observed_at) FILTER (WHERE verification IS NOT NULL) AS verified_at
FROM boundaries GROUP BY source, policy_id, employee, account, resource, episode
HAVING sum(findings)>0
), activity AS (
  SELECT b.source,b.policy_id,b.employee,b.account,b.resource,b.episode,
    jsonb_agg(jsonb_build_object('id',a.event_id,'type',a.kind,'actor',a.actor,'note',a.note,
      'recorded_at',a.recorded_at) ORDER BY a.recorded_at,a.event_id) AS history,
    (array_agg(a.actor ORDER BY a.recorded_at DESC,a.event_id DESC)
      FILTER (WHERE a.kind='take_ownership'))[1] AS owner
  FROM incident_activity a
  JOIN observations o ON o.id=a.review_id AND o.employee=a.employee AND o.resource=a.resource AND o.excess
  JOIN boundaries b USING (source,policy_id,account,observed_at)
  WHERE a.organization_id=$1 AND b.employee=o.employee AND b.resource=o.resource
  GROUP BY b.source,b.policy_id,b.employee,b.account,b.resource,b.episode
)
SELECT s.*, a.owner, coalesce(a.history,'[]'::jsonb) AS activity
FROM summaries s LEFT JOIN activity a USING (source,policy_id,employee,account,resource,episode)
ORDER BY s.verified_at IS NOT NULL,s.last_excess_at DESC,s.source,s.policy_id,s.employee,s.account,s.resource
`;


import { scopedQuery } from "./store.mjs";
import { otherSystemAccess } from "./leaver-access.mjs";

// Loads one incident and the access-review row that opened it, for the caller's organization.
export async function loadIncidentCase(organization, { review, employee, resource }) {
  const { rows } = await scopedQuery("assessment", organization, episodes, [organization]);
  const incident = rows.find(
    (r) => r.opening_review === review && r.employee === employee && JSON.stringify(r.resource) === JSON.stringify(resource),
  );
  if (!incident) return null;
  const { rows: reviews } = await scopedQuery(
    "assessment",
    organization,
    "SELECT report FROM access_reviews WHERE organization_id=$1 AND id=$2",
    [organization, review],
  );
  const report = reviews[0]?.report;
  const row = report?.rows?.find(
    (r) => r.employeeId === employee && JSON.stringify(r.resource) === JSON.stringify(resource),
  );
  return {
    otherSystems: await otherSystemAccess(organization, employee),
    incident,
    review: report
      ? { observedAt: report.observedAt, hrObserved: report.hrObserved, policy: report.policy, row }
      : null,
  };
}
