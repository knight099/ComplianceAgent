-- Data classification reports (database tables, document libraries) from relays.
CREATE TABLE IF NOT EXISTS data_classifications (
  organization_id text NOT NULL REFERENCES organizations(id),
  id text NOT NULL CHECK (id ~ '^[a-f0-9]{64}$'),
  system text NOT NULL CHECK (system IN ('postgres','m365')),
  source text NOT NULL,
  observed_at timestamptz NOT NULL,
  submitted_by text NOT NULL,
  report jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id)
);
CREATE INDEX IF NOT EXISTS data_classifications_latest ON data_classifications(organization_id, source, observed_at DESC);
ALTER TABLE data_classifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_classifications FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS data_classifications_scope ON data_classifications;
CREATE POLICY data_classifications_scope ON data_classifications TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT ON data_classifications TO complyos_assessment;
DROP TRIGGER IF EXISTS ledger_insert ON data_classifications;
CREATE TRIGGER ledger_insert AFTER INSERT ON data_classifications FOR EACH ROW EXECUTE FUNCTION public.ledger_record('hash');
