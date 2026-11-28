CREATE TABLE IF NOT EXISTS incident_activity (
  organization_id text NOT NULL,
  event_id uuid NOT NULL,
  review_id text NOT NULL,
  employee text NOT NULL,
  resource jsonb NOT NULL,
  kind text NOT NULL CHECK (kind IN ('take_ownership','investigation','manual_remediation')),
  note text NOT NULL CHECK (length(note) <= 2000 AND (kind = 'take_ownership' OR length(trim(note)) > 0)),
  actor text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id,event_id),
  FOREIGN KEY (organization_id,review_id) REFERENCES access_reviews(organization_id,id)
);
CREATE INDEX IF NOT EXISTS incident_activity_review ON incident_activity(organization_id,review_id);
ALTER TABLE incident_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE incident_activity FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS activity_scope ON incident_activity;
CREATE POLICY activity_scope ON incident_activity TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT ON incident_activity TO complyos_assessment;
