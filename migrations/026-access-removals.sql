-- Entra ID joins GitHub and AWS as a leaver access source.
ALTER TABLE leaver_access_reports DROP CONSTRAINT IF EXISTS leaver_access_reports_system_check;
ALTER TABLE leaver_access_reports ADD CONSTRAINT leaver_access_reports_system_check
  CHECK (system IN ('github','aws','entra','mysql','sqlserver','okta','ad','snowflake'));

-- Removal of a leaver's access in GitHub, AWS IAM or Entra ID.
-- proposed -> approved | rejected ; approved -> leased -> executed | failed ;
-- executed -> verified | reopened (decided by the next independent leaver report).
CREATE TABLE IF NOT EXISTS access_removals (
  organization_id text NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL,
  employee text NOT NULL CHECK (length(employee) BETWEEN 1 AND 200),
  system text NOT NULL CHECK (system IN ('github','aws','entra')),
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 200),
  account text NOT NULL CHECK (length(account) BETWEEN 1 AND 200),
  action text NOT NULL CHECK (action IN ('github.remove_member','aws.disable_credentials','entra.disable_account')),
  evidence_report text NOT NULL,
  evidence_observed_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'proposed'
    CHECK (state IN ('proposed','approved','rejected','leased','executed','failed','verified','reopened')),
  proposer text NOT NULL,
  reason text NOT NULL CHECK (length(reason) <= 1000),
  approver text,
  decided_at timestamptz,
  decision_note text CHECK (length(decision_note) <= 1000),
  lease_holder text,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  receipt jsonb,
  executed_at timestamptz,
  verification_report text,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, evidence_report) REFERENCES leaver_access_reports(organization_id, id),
  CHECK (approver IS NULL OR approver <> proposer)
);
-- At most one active removal per account.
CREATE UNIQUE INDEX IF NOT EXISTS access_removals_active ON access_removals(organization_id, system, source, account)
  WHERE state IN ('proposed','approved','leased','executed');
CREATE INDEX IF NOT EXISTS access_removals_employee ON access_removals(organization_id, employee);
ALTER TABLE access_removals ENABLE ROW LEVEL SECURITY;
ALTER TABLE access_removals FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS access_removals_scope ON access_removals;
CREATE POLICY access_removals_scope ON access_removals TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT, UPDATE ON access_removals TO complyos_assessment;
