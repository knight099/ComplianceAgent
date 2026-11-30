-- Approved audit plans: the checks an organization decided to run, with their policy citations.
CREATE TABLE IF NOT EXISTS audit_plans (
  organization_id text NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL,
  plan jsonb NOT NULL,
  documents jsonb NOT NULL,
  mode text NOT NULL CHECK (mode IN ('model','rules')),
  approved_by text NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id)
);
CREATE INDEX IF NOT EXISTS audit_plans_latest ON audit_plans(organization_id, approved_at DESC);
ALTER TABLE audit_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_plans FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS audit_plans_scope ON audit_plans;
CREATE POLICY audit_plans_scope ON audit_plans TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT ON audit_plans TO complyos_assessment;
