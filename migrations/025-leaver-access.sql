-- Leaver access reports from non-database systems (GitHub, AWS IAM).
CREATE TABLE IF NOT EXISTS leaver_access_reports (
  organization_id text NOT NULL REFERENCES organizations(id),
  id text NOT NULL CHECK (id ~ '^[a-f0-9]{64}$'),
  system text NOT NULL CHECK (system IN ('github','aws')),
  source text NOT NULL,
  observed_at timestamptz NOT NULL,
  submitted_by text NOT NULL,
  report jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id)
);
CREATE INDEX IF NOT EXISTS leaver_access_latest ON leaver_access_reports(organization_id, system, source, observed_at DESC);
ALTER TABLE leaver_access_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE leaver_access_reports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS leaver_access_scope ON leaver_access_reports;
CREATE POLICY leaver_access_scope ON leaver_access_reports TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT ON leaver_access_reports TO complyos_assessment;
