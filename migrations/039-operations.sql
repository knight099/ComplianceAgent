-- High availability and monitoring.
-- 1. Laptop enrollment keys live in the database so every app replica sees them.
CREATE TABLE IF NOT EXISTS device_keys (
  device text PRIMARY KEY CHECK (device ~ '^[a-zA-Z0-9_-]{1,64}$'),
  organization_id text NOT NULL REFERENCES organizations(id),
  key text NOT NULL CHECK (key ~ '^[0-9a-f]{64}$'),
  enrolled_by text NOT NULL,
  enrolled_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz
);
ALTER TABLE device_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE device_keys FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS device_keys_scope ON device_keys;
CREATE POLICY device_keys_scope ON device_keys TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT, UPDATE ON device_keys TO complyos_assessment;
-- Device uploads authenticate before their organization is known.
CREATE OR REPLACE FUNCTION public.device_key(p_device text)
RETURNS TABLE(key text, organization_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
 SELECT key, organization_id FROM public.device_keys WHERE device = p_device AND revoked_at IS NULL
$$;

-- 2. Installation-wide health numbers for monitoring. Counts only: no organization names or IDs.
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
$$;
REVOKE ALL ON FUNCTION public.device_key(text), public.metrics_snapshot() FROM PUBLIC;
DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='complyos_app') THEN
   GRANT EXECUTE ON FUNCTION public.device_key(text), public.metrics_snapshot() TO complyos_app;
 END IF;
END $$;
