-- Direct connections: ComplyOS runs the collection itself with an encrypted stored credential,
-- instead of a relay inside the customer's network. The credential is sealed by the application
-- (AES-256-GCM, key outside the database); the ciphertext is never returned by any API.
CREATE TABLE IF NOT EXISTS managed_connections (
  organization_id text NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider IN ('github','entra','okta','m365','zoho-people','workday','darwinbox','postgres','mysql','sqlserver')),
  source text NOT NULL CHECK (source ~ '^[A-Za-z0-9_.:@-]{1,160}$'),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 160),
  auth text NOT NULL CHECK (auth IN ('oauth','token')),
  settings jsonb NOT NULL DEFAULT '{}',
  secret bytea NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ok','failing')),
  last_run_at timestamptz,
  last_error text CHECK (length(last_error) <= 500),
  last_report_id text,
  interval_minutes integer NOT NULL DEFAULT 360 CHECK (interval_minutes BETWEEN 15 AND 10080),
  next_run_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  PRIMARY KEY (organization_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS managed_connections_source ON managed_connections (organization_id, source) WHERE revoked_at IS NULL;
ALTER TABLE managed_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE managed_connections FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS managed_connections_scope ON managed_connections;
CREATE POLICY managed_connections_scope ON managed_connections TO complyos_assessment
  USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
  WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT, UPDATE ON managed_connections TO complyos_assessment;

-- The reviewed employee-to-login mapping a connection needs (for example employee ID to GitHub login).
CREATE TABLE IF NOT EXISTS connection_mappings (
  organization_id text NOT NULL REFERENCES organizations(id),
  source text NOT NULL,
  mapping jsonb NOT NULL CHECK (jsonb_typeof(mapping) = 'object'),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, source)
);
ALTER TABLE connection_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE connection_mappings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS connection_mappings_scope ON connection_mappings;
CREATE POLICY connection_mappings_scope ON connection_mappings TO complyos_assessment
  USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
  WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT, UPDATE ON connection_mappings TO complyos_assessment;

-- Which connections are due, across organizations, for the scheduled collector.
CREATE OR REPLACE FUNCTION public.due_managed_connections()
RETURNS TABLE(organization_id text, id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.organization_id, c.id FROM public.managed_connections c
  WHERE c.revoked_at IS NULL AND c.next_run_at <= clock_timestamp() ORDER BY c.next_run_at LIMIT 50
$$;
REVOKE ALL ON FUNCTION public.due_managed_connections() FROM PUBLIC;
DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='complyos_app') THEN
   GRANT EXECUTE ON FUNCTION public.due_managed_connections() TO complyos_app;
 END IF;
END $$;
