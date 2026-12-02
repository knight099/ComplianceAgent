-- Microsoft 365 sharing reviews: files shared with "Anyone with the link".
CREATE TABLE IF NOT EXISTS sharing_reviews (
  organization_id text NOT NULL REFERENCES organizations(id),
  id text NOT NULL CHECK (id ~ '^[a-f0-9]{64}$'),
  source text NOT NULL,
  observed_at timestamptz NOT NULL,
  submitted_by text NOT NULL,
  report jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id)
);
CREATE INDEX IF NOT EXISTS sharing_reviews_latest ON sharing_reviews(organization_id, source, observed_at DESC);
ALTER TABLE sharing_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE sharing_reviews FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sharing_reviews_scope ON sharing_reviews;
CREATE POLICY sharing_reviews_scope ON sharing_reviews TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT ON sharing_reviews TO complyos_assessment;

-- Public links are removed through the same two-person removal workflow.
ALTER TABLE access_removals ADD COLUMN IF NOT EXISTS evidence_kind text NOT NULL DEFAULT 'leaver'
  CHECK (evidence_kind IN ('leaver','sharing'));
ALTER TABLE access_removals ADD COLUMN IF NOT EXISTS target jsonb;
ALTER TABLE access_removals DROP CONSTRAINT IF EXISTS access_removals_organization_id_evidence_report_fkey;
ALTER TABLE access_removals DROP CONSTRAINT IF EXISTS access_removals_system_check;
-- The full lists live here because this file re-runs on every start (later systems included).
ALTER TABLE access_removals ADD CONSTRAINT access_removals_system_check CHECK (system IN ('github','aws','entra','m365','mysql','sqlserver','okta','ad','snowflake'));
ALTER TABLE access_removals DROP CONSTRAINT IF EXISTS access_removals_action_check;
ALTER TABLE access_removals ADD CONSTRAINT access_removals_action_check CHECK (action IN
  ('github.remove_member','aws.disable_credentials','entra.disable_account','m365.remove_anyone_links',
   'mysql.lock_account','sqlserver.disable_login','okta.suspend_user','ad.disable_account','snowflake.disable_user'));
-- The evidence must exist in the table its kind names.
CREATE OR REPLACE FUNCTION access_removal_evidence_exists() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.evidence_kind = 'leaver' AND NOT EXISTS (SELECT 1 FROM leaver_access_reports
       WHERE organization_id = NEW.organization_id AND id = NEW.evidence_report) THEN
    RAISE EXCEPTION 'leaver evidence report not found' USING ERRCODE = '23503';
  ELSIF NEW.evidence_kind = 'sharing' AND NOT EXISTS (SELECT 1 FROM sharing_reviews
       WHERE organization_id = NEW.organization_id AND id = NEW.evidence_report) THEN
    RAISE EXCEPTION 'sharing evidence report not found' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS access_removal_evidence ON access_removals;
CREATE TRIGGER access_removal_evidence BEFORE INSERT ON access_removals
  FOR EACH ROW EXECUTE FUNCTION access_removal_evidence_exists();
