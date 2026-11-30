-- Native SIEM (Splunk, Microsoft Sentinel) and ticketing (ServiceNow, Jira) integrations.
-- The collection monitor reads the evidence vault and alerts under a dedicated role and
-- records what it has sent, so delivery resumes after a restart without gaps.
DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='complyos_integration') THEN
   CREATE ROLE complyos_integration NOLOGIN NOSUPERUSER NOBYPASSRLS;
 END IF;
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='complyos_integration' AND (rolsuper OR rolbypassrls OR rolcanlogin)) THEN
   RAISE EXCEPTION 'complyos_integration must be a restricted non-login role';
 END IF;
END $$;
GRANT USAGE ON SCHEMA public TO complyos_integration;

CREATE TABLE IF NOT EXISTS integration_status (
  organization_id text NOT NULL REFERENCES organizations(id),
  integration text NOT NULL CHECK (integration ~ '^[a-z0-9][a-z0-9-]{0,40}$'),
  kind text NOT NULL CHECK (kind IN ('splunk','sentinel','servicenow','jira')),
  ledger_seq bigint NOT NULL DEFAULT 0,
  sent bigint NOT NULL DEFAULT 0,
  last_attempt_at timestamptz,
  last_success_at timestamptz,
  last_error text CHECK (length(last_error) <= 500),
  consecutive_failures integer NOT NULL DEFAULT 0,
  PRIMARY KEY (organization_id, integration)
);
CREATE TABLE IF NOT EXISTS integration_alert_events (
  organization_id text NOT NULL,
  integration text NOT NULL,
  alert_id bigint NOT NULL,
  transition text NOT NULL CHECK (transition IN ('opened','resolved')),
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, integration, alert_id, transition),
  FOREIGN KEY (organization_id, integration) REFERENCES integration_status(organization_id, integration)
);
CREATE TABLE IF NOT EXISTS integration_tickets (
  organization_id text NOT NULL,
  integration text NOT NULL,
  subject_kind text NOT NULL CHECK (subject_kind IN ('collection_alert','access_removal')),
  subject_id text NOT NULL,
  ticket_ref text NOT NULL,           -- ServiceNow sys_id or Jira issue key
  ticket_number text NOT NULL,        -- ServiceNow number or Jira issue key
  ticket_url text,
  last_state text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, integration, subject_kind, subject_id),
  FOREIGN KEY (organization_id, integration) REFERENCES integration_status(organization_id, integration)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['integration_status','integration_alert_events','integration_tickets'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS integration_scope ON %I', t);
    EXECUTE format($p$CREATE POLICY integration_scope ON %I TO complyos_integration, complyos_assessment
      USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
      WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''))$p$, t);
  END LOOP;
  -- Read access for the integration role to what it forwards, within one organization.
  FOREACH t IN ARRAY ARRAY['evidence_ledger','collection_alerts','access_removals','admin_events','ai_activity','incident_activity'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS integration_read ON %I', t);
    EXECUTE format($p$CREATE POLICY integration_read ON %I FOR SELECT TO complyos_integration
      USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))$p$, t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON integration_status, integration_alert_events, integration_tickets TO complyos_integration;
GRANT SELECT ON integration_status, integration_tickets TO complyos_assessment;
GRANT SELECT ON evidence_ledger, collection_alerts, ai_activity TO complyos_integration;
GRANT SELECT (organization_id, id, employee, system, source, account, action, state, proposer, approver,
  decided_at, approval_expires_at, attempts, executed_at, verified_at, created_at, updated_at) ON access_removals TO complyos_integration;
GRANT SELECT (organization_id, id, actor, action, target, recorded_at) ON admin_events TO complyos_integration;
GRANT SELECT (organization_id, event_id, review_id, kind, actor, recorded_at) ON incident_activity TO complyos_integration;
DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='complyos_worker') THEN
   GRANT complyos_integration TO complyos_worker WITH INHERIT FALSE;
 END IF;
END $$;

-- Metrics: integrations that are failing.
CREATE OR REPLACE FUNCTION public.metrics_snapshot()
RETURNS TABLE(metric text, label text, value double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT 'removals', state, count(*)::float8 FROM public.access_removals GROUP BY state
  UNION ALL SELECT 'removals_approval_expiring_1h', '', count(*)::float8 FROM public.access_removals
    WHERE state = 'approved' AND approval_expires_at < now() + interval '1 hour'
  UNION ALL SELECT 'removals_attempts_abandoned_24h', '', count(*)::float8 FROM public.removal_attempts
    WHERE outcome = 'abandoned' AND finished_at > now() - interval '24 hours'
  UNION ALL SELECT 'grant_verification_overdue', '', count(*)::float8 FROM public.grant_executions
    WHERE state = 'awaiting_verification' AND finished_at < now() - interval '15 minutes'
  UNION ALL SELECT 'collection_alerts_open', '', count(*)::float8 FROM public.collection_alerts WHERE resolved_at IS NULL
  UNION ALL SELECT 'sources_reporting_24h', '', count(DISTINCT source)::float8 FROM (
      SELECT source FROM public.leaver_access_reports WHERE observed_at > now() - interval '24 hours'
      UNION SELECT source FROM public.access_reviews WHERE observed_at > now() - interval '24 hours'
      UNION SELECT source FROM public.sharing_reviews WHERE observed_at > now() - interval '24 hours') s
  UNION ALL SELECT 'ledger_entries', '', count(*)::float8 FROM public.evidence_ledger
  UNION ALL SELECT 'ledger_last_checkpoint_age_seconds', '', coalesce(extract(epoch FROM now() - max(created_at)), -1)::float8 FROM public.ledger_checkpoints
  UNION ALL SELECT 'sessions_active', '', count(*)::float8 FROM public.operator_sessions WHERE revoked_at IS NULL AND expires_at > now()
  UNION ALL SELECT 'relays_active', '', count(*)::float8 FROM public.access_identities WHERE kind = 'relay' AND revoked_at IS NULL
  UNION ALL SELECT 'organizations', '', count(*)::float8 FROM public.organizations
  UNION ALL SELECT 'integrations_failing', kind, count(*) FILTER (WHERE consecutive_failures > 0)::float8 FROM public.integration_status GROUP BY kind
  UNION ALL SELECT 'integration_backlog_seconds', kind, coalesce(max(extract(epoch FROM now() - last_success_at)), -1)::float8 FROM public.integration_status GROUP BY kind
$$;
REVOKE ALL ON FUNCTION public.metrics_snapshot() FROM PUBLIC;
DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='complyos_app') THEN
   GRANT EXECUTE ON FUNCTION public.metrics_snapshot() TO complyos_app;
 END IF;
END $$;
