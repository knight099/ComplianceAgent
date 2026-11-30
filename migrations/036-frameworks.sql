-- Organization-defined compliance frameworks (for example RBI directions or internal standards).
CREATE TABLE IF NOT EXISTS org_frameworks (
  organization_id text NOT NULL REFERENCES organizations(id),
  id text NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
  name text NOT NULL,
  version text NOT NULL,
  controls jsonb NOT NULL,
  uploaded_by text NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_at timestamptz,
  PRIMARY KEY (organization_id, id)
);
ALTER TABLE org_frameworks ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_frameworks FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_frameworks_scope ON org_frameworks;
CREATE POLICY org_frameworks_scope ON org_frameworks TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT, UPDATE ON org_frameworks TO complyos_assessment;
DROP TRIGGER IF EXISTS ledger_change ON org_frameworks;
CREATE TRIGGER ledger_change AFTER INSERT OR UPDATE ON org_frameworks FOR EACH ROW EXECUTE FUNCTION public.ledger_record('snapshot');
