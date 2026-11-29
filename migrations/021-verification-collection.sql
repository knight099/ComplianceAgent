ALTER TABLE grant_executions ADD COLUMN IF NOT EXISTS verification_requested_at timestamptz;

CREATE OR REPLACE VIEW grant_verification_results WITH (security_invoker=true) AS
SELECT x.organization_id,x.proposal_id,verification.*
FROM grant_executions x
JOIN grant_proposals p ON p.organization_id=x.organization_id AND p.id=x.proposal_id
JOIN access_reviews r ON r.organization_id=p.organization_id AND r.id=p.review_id
CROSS JOIN LATERAL (
      SELECT v.observed_at, coalesce(min(v.id) FILTER (WHERE retained.confirmed),min(v.id)) AS review_id,
        CASE WHEN bool_and(coalesce(item->>'outcome'='AS_EXPECTED' AND item->>'observed'='none'
          AND obs->>'coverage'='observed' AND obs->>'observedAt'=v.report->>'observedAt'
          AND item->'evidence'->'grantTarget'=x.target,false)) THEN 'verified_removed'
          WHEN bool_or(retained.confirmed) THEN 'access_remains' ELSE 'inconclusive' END AS result
      FROM access_reviews v CROSS JOIN LATERAL jsonb_array_elements(v.report->'rows') item
      CROSS JOIN LATERAL jsonb_array_elements(item->'evidence'->'observations') obs
      CROSS JOIN LATERAL (SELECT item->>'observed'='read' AND obs->>'coverage' IN ('observed','partial')
        AND obs->>'observedAt'=v.report->>'observedAt' AND item->'evidence'->'grantTarget'=x.target AS confirmed) retained
      WHERE x.state='awaiting_verification' AND v.organization_id=p.organization_id AND v.source=x.source
        AND v.submitted_by<>x.relay AND v.observed_at>x.finished_at AND v.observed_at<=statement_timestamp()
        AND v.report->'policy'->>'id'=r.report->'policy'->>'id' AND item->>'employeeId'=p.employee
        AND item->'resource'=p.resource AND item->>'databaseRole'=p.account AND obs->>'kind'='postgres.catalog-select'
      GROUP BY v.observed_at ORDER BY v.observed_at DESC LIMIT 1
    ) verification;
GRANT SELECT ON grant_verification_results TO complyos_assessment;
