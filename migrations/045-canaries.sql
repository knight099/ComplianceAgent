-- Canary records: test values the customer planted in a known place (a database table, a file on
-- a laptop, a SharePoint library). ComplyOS stores where and what kind, never the value, and
-- checks that the next scan of that place found it. A miss means the scanner has a blind spot.
CREATE TABLE IF NOT EXISTS canaries (
  organization_id text NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('table', 'library', 'laptop-file')),
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 200),
  location text NOT NULL CHECK (length(location) BETWEEN 1 AND 400),
  category text NOT NULL CHECK (category ~ '^[a-z_]{2,40}$'),
  planted_by text NOT NULL,
  planted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_at timestamptz,
  PRIMARY KEY (organization_id, id)
);
ALTER TABLE canaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE canaries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS canary_scope ON canaries;
CREATE POLICY canary_scope ON canaries TO complyos_assessment
  USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
  WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT, UPDATE ON canaries TO complyos_assessment;
DROP TRIGGER IF EXISTS ledger_change ON canaries;
CREATE TRIGGER ledger_change AFTER INSERT OR UPDATE ON canaries FOR EACH ROW EXECUTE FUNCTION public.ledger_record('snapshot');
