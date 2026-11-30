-- Audit trail of every AI call. Records who asked, what kind of operation, which model,
-- the outcome and cost. Prompts, replies, keys and personal data are never stored.
CREATE TABLE IF NOT EXISTS ai_activity (
  organization_id text NOT NULL,
  id uuid NOT NULL,
  actor text NOT NULL,
  operation text NOT NULL CHECK (operation IN ('test','explain','plan','investigate')),
  provider text,
  model text,
  mode text NOT NULL CHECK (mode IN ('model','rules','blocked')),
  outcome text NOT NULL CHECK (length(outcome) <= 200),
  model_calls integer NOT NULL DEFAULT 0 CHECK (model_calls >= 0),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  latency_ms integer NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
  masked integer NOT NULL DEFAULT 0 CHECK (masked >= 0),
  request_id text CHECK (length(request_id) <= 128),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id)
);
CREATE INDEX IF NOT EXISTS ai_activity_recent ON ai_activity(organization_id, recorded_at DESC);
ALTER TABLE ai_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_activity FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ai_activity_scope ON ai_activity;
CREATE POLICY ai_activity_scope ON ai_activity TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT ON ai_activity TO complyos_assessment;
