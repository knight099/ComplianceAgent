-- Register of signed audit reports. Append-only for the application.
CREATE TABLE IF NOT EXISTS audit_reports (
  organization_id text NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  signature text NOT NULL,
  key_id text NOT NULL,
  generated_by text NOT NULL,
  summary jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id)
);
CREATE INDEX IF NOT EXISTS audit_reports_hash ON audit_reports(organization_id, sha256);
ALTER TABLE audit_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_reports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS audit_reports_scope ON audit_reports;
CREATE POLICY audit_reports_scope ON audit_reports TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT ON audit_reports TO complyos_assessment;
