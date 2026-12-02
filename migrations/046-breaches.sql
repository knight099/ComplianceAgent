-- Personal data breach register (DPDP Rules 2025, rule 7): when it was discovered, which systems,
-- and when the Data Protection Board and the affected people were told. The 72-hour clock for the
-- Board's detailed report runs from discovery.
CREATE TABLE IF NOT EXISTS breaches (
  organization_id text NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  systems text[] NOT NULL DEFAULT '{}' CHECK (cardinality(systems) <= 100),
  discovered_at timestamptz NOT NULL,
  board_notified_at timestamptz,
  principals_notified_at timestamptz,
  closed_at timestamptz,
  recorded_by text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by text,
  PRIMARY KEY (organization_id, id)
);
ALTER TABLE breaches ENABLE ROW LEVEL SECURITY;
ALTER TABLE breaches FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS breach_scope ON breaches;
CREATE POLICY breach_scope ON breaches TO complyos_assessment
  USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
  WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT, UPDATE ON breaches TO complyos_assessment;
DROP TRIGGER IF EXISTS ledger_change ON breaches;
CREATE TRIGGER ledger_change AFTER INSERT OR UPDATE ON breaches FOR EACH ROW EXECUTE FUNCTION public.ledger_record('snapshot');
