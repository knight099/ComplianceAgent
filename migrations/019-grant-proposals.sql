-- A proposal has one operation: revoke table-level SELECT from the finding's database role.
CREATE TABLE IF NOT EXISTS grant_proposals (
  organization_id text NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  review_id text NOT NULL,
  employee text NOT NULL,
  resource jsonb NOT NULL,
  account text NOT NULL,
  proposer text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (organization_id,id),
  UNIQUE (organization_id,review_id,employee,resource),
  FOREIGN KEY (organization_id, review_id) REFERENCES access_reviews(organization_id,id)
);
CREATE TABLE IF NOT EXISTS grant_decisions (
  organization_id text NOT NULL,
  proposal_id uuid NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approved','rejected')),
  reviewer text NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (organization_id,proposal_id),
  FOREIGN KEY (organization_id,proposal_id) REFERENCES grant_proposals(organization_id,id)
);
ALTER TABLE grant_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE grant_proposals FORCE ROW LEVEL SECURITY;
ALTER TABLE grant_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE grant_decisions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS proposal_scope ON grant_proposals;
CREATE POLICY proposal_scope ON grant_proposals TO complyos_assessment
 USING (organization_id=nullif(current_setting('complyos.organization_id',true),''));
DROP POLICY IF EXISTS decision_scope ON grant_decisions;
CREATE POLICY decision_scope ON grant_decisions TO complyos_assessment
 USING (organization_id=nullif(current_setting('complyos.organization_id',true),''));
GRANT SELECT,INSERT ON grant_proposals,grant_decisions TO complyos_assessment;

CREATE OR REPLACE VIEW actionable_grants WITH (security_invoker=true) AS
SELECT r.organization_id,r.id AS review_id,row->>'employeeId' AS employee,
       row->>'databaseRole' AS account,row->'resource' AS resource
FROM access_reviews r CROSS JOIN LATERAL jsonb_array_elements(r.report->'rows') items(row)
WHERE r.observed_at BETWEEN statement_timestamp()-interval '24 hours' AND statement_timestamp()
 AND row->>'outcome'='EXCESS_ACCESS'
 AND row->'evidence'->'directTableSelect'='true'::jsonb
 AND EXISTS (SELECT FROM jsonb_array_elements(row->'evidence'->'observations') obs
             WHERE obs->>'kind'='postgres.catalog-select' AND obs->>'coverage'='observed'
             AND obs->>'observedAt'=r.report->>'observedAt')
 AND NOT EXISTS (SELECT FROM access_reviews newer
   WHERE newer.organization_id=r.organization_id AND newer.source=r.source
     AND newer.report->'policy'->>'id'=r.report->'policy'->>'id'
     AND newer.observed_at>=r.observed_at AND newer.id<>r.id)
 AND coalesce((SELECT version FROM policy_revisions p WHERE p.organization_id=r.organization_id
   AND p.source=r.source AND p.policy_id=r.report->'policy'->>'id' AND p.effective_at<=statement_timestamp()
   ORDER BY effective_at DESC LIMIT 1), r.report->'policy'->>'version')=r.report->'policy'->>'version';
GRANT SELECT ON actionable_grants TO complyos_assessment;
