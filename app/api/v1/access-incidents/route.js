import { requireOperator } from "../../../../lib/auth.mjs";
import { scopedQuery } from "../../../../lib/store.mjs";

export const dynamic = "force-dynamic";

// Reconstruct episodes from immutable receipts in collection order. A late upload
// and a retry therefore have the same effect as collecting the evidence in order.
const episodes = `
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
)
SELECT source, policy_id, employee, account, resource,
  min(observed_at) FILTER (WHERE finding IS NOT NULL) AS opened_at,
  (array_agg(finding ORDER BY observed_at) FILTER (WHERE finding IS NOT NULL))[1] AS opening_review,
  max(observed_at) FILTER (WHERE finding IS NOT NULL) AS last_excess_at,
  sum(findings)::integer AS findings, max(verification) AS verification_review,
  max(observed_at) FILTER (WHERE verification IS NOT NULL) AS verified_at
FROM boundaries GROUP BY source, policy_id, employee, account, resource, episode
HAVING sum(findings)>0
ORDER BY max(verification) IS NOT NULL, max(observed_at) DESC, source, policy_id, employee, account, resource
`;

export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const { rows } = await scopedQuery("assessment", operator.organization_id, episodes, [operator.organization_id]);
  return Response.json(rows, { headers: { "Cache-Control": "no-store" } });
}
