-- Approvals expire, and every execution attempt is journaled so a crashed executor is
-- visible and its work is retried safely (all removal actions are idempotent).
ALTER TABLE access_removals ADD COLUMN IF NOT EXISTS approval_expires_at timestamptz;
ALTER TABLE access_removals DROP CONSTRAINT IF EXISTS access_removals_state_check;
ALTER TABLE access_removals ADD CONSTRAINT access_removals_state_check CHECK (state IN
  ('proposed','approved','rejected','leased','executed','failed','verified','reopened','expired'));

CREATE TABLE IF NOT EXISTS removal_attempts (
  organization_id text NOT NULL,
  removal_id uuid NOT NULL,
  attempt integer NOT NULL,
  id text GENERATED ALWAYS AS (removal_id::text || '#' || attempt) STORED,
  executor text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_until timestamptz NOT NULL,
  finished_at timestamptz,
  outcome text CHECK (outcome IN ('executed','failed','abandoned')),
  detail text CHECK (length(detail) <= 2000),
  PRIMARY KEY (organization_id, removal_id, attempt),
  FOREIGN KEY (organization_id, removal_id) REFERENCES access_removals(organization_id, id)
);
ALTER TABLE removal_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE removal_attempts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS removal_attempts_scope ON removal_attempts;
CREATE POLICY removal_attempts_scope ON removal_attempts TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT, UPDATE ON removal_attempts TO complyos_assessment;
-- Every attempt and its outcome is part of the evidence vault.
DROP TRIGGER IF EXISTS ledger_change ON removal_attempts;
CREATE TRIGGER ledger_change AFTER INSERT OR UPDATE ON removal_attempts FOR EACH ROW EXECUTE FUNCTION public.ledger_record('snapshot');
