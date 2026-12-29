-- Activity checks: sign-ins from unmanaged devices, downloads of files from confidential libraries,
-- and bulk reads of sensitive tables. Reports hold counts per person, device, file or table, never
-- file contents or row values. Findings are worked out when they are read, from the latest reports,
-- the data map and the HR feed.
CREATE TABLE IF NOT EXISTS activity_reports (
  organization_id text NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  source text NOT NULL CHECK (source ~ '^[A-Za-z0-9_.:@/-]{1,200}$'),
  kind text NOT NULL CHECK (kind IN ('sign-ins','downloads','reads')),
  observed_at timestamptz NOT NULL,
  received_from text NOT NULL,
  report jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id)
);
CREATE INDEX IF NOT EXISTS activity_reports_latest ON activity_reports (organization_id, source, kind, observed_at DESC);
ALTER TABLE activity_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_reports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS activity_reports_scope ON activity_reports;
CREATE POLICY activity_reports_scope ON activity_reports TO complyos_assessment
  USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
  WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT ON activity_reports TO complyos_assessment;
