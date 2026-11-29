CREATE TABLE IF NOT EXISTS verification_attempts (
  organization_id text NOT NULL,
  proposal_id uuid NOT NULL,
  requested_at timestamptz NOT NULL,
  collector text,
  reason text NOT NULL CHECK (reason IN ('initial','retry','inconclusive','legacy')),
  PRIMARY KEY (organization_id,proposal_id,requested_at),
  FOREIGN KEY (organization_id,proposal_id) REFERENCES grant_executions(organization_id,proposal_id)
);
ALTER TABLE verification_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE verification_attempts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS verification_attempt_scope ON verification_attempts;
CREATE POLICY verification_attempt_scope ON verification_attempts TO complyos_assessment
 USING (organization_id=nullif(current_setting('complyos.organization_id',true),''));
GRANT SELECT,INSERT ON verification_attempts TO complyos_assessment;

-- Only the most recent claim time was retained before this migration.
INSERT INTO verification_attempts(organization_id,proposal_id,requested_at,reason)
SELECT x.organization_id,x.proposal_id,x.verification_requested_at,'legacy'
FROM grant_executions x WHERE x.verification_requested_at IS NOT NULL
  AND NOT EXISTS (SELECT FROM verification_attempts a WHERE a.organization_id=x.organization_id AND a.proposal_id=x.proposal_id)
ON CONFLICT DO NOTHING;
