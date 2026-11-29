CREATE TABLE IF NOT EXISTS grant_executions (
  organization_id text NOT NULL,
  proposal_id uuid NOT NULL,
  source text NOT NULL,
  target jsonb NOT NULL,
  requested_by text NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','leased','awaiting_verification','needs_review')),
  lease uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  relay text,
  outcome text,
  finished_at timestamptz,
  PRIMARY KEY (organization_id,proposal_id),
  FOREIGN KEY (organization_id,proposal_id) REFERENCES grant_decisions(organization_id,proposal_id)
);
CREATE INDEX IF NOT EXISTS grant_execution_poll ON grant_executions(organization_id,source,state,queued_at);
ALTER TABLE grant_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE grant_executions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS execution_scope ON grant_executions;
CREATE POLICY execution_scope ON grant_executions TO complyos_assessment
 USING (organization_id=nullif(current_setting('complyos.organization_id',true),''));
GRANT SELECT,INSERT,UPDATE ON grant_executions TO complyos_assessment;
