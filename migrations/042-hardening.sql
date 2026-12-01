-- Fixes from the 1 December 2026 code audit.

-- 1. Raising someone's privileges (admin role or removal-approval rights) needs a second
--    administrator: the request is stored here and applied only when another admin confirms.
CREATE TABLE IF NOT EXISTS privilege_requests (
  organization_id text NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL,
  target text NOT NULL,
  role text NOT NULL CHECK (role IN ('reviewer','analyst','admin')),
  can_approve boolean NOT NULL,
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by text,
  decided_at timestamptz,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','confirmed','cancelled')),
  PRIMARY KEY (organization_id, id),
  CHECK (state <> 'confirmed' OR decided_by <> requested_by)
);
CREATE UNIQUE INDEX IF NOT EXISTS privilege_requests_open ON privilege_requests(organization_id, target) WHERE state = 'pending';
ALTER TABLE privilege_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE privilege_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS privilege_requests_scope ON privilege_requests;
CREATE POLICY privilege_requests_scope ON privilege_requests TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT, UPDATE ON privilege_requests TO complyos_assessment;
DROP TRIGGER IF EXISTS ledger_change ON privilege_requests;
CREATE TRIGGER ledger_change AFTER INSERT OR UPDATE ON privilege_requests FOR EACH ROW EXECUTE FUNCTION public.ledger_record('snapshot');

-- 2. Laptop names belong to an organization: two customers may both have "LAPTOP-1", and
--    enrolling one does not reveal that the other exists. Uploads try each candidate key.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'device_keys'::regclass AND contype = 'p'
             AND array_length(conkey, 1) = 1) THEN
    ALTER TABLE device_keys DROP CONSTRAINT device_keys_pkey;
    ALTER TABLE device_keys ADD PRIMARY KEY (organization_id, device);
  END IF;
END $$;
-- Whether a device was ever enrolled (revoked included), so a revoked laptop is never
-- accepted through the legacy key file.
CREATE OR REPLACE FUNCTION public.device_known(p_device text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT FROM public.device_keys WHERE device = p_device)
$$;
REVOKE ALL ON FUNCTION public.device_known(text) FROM PUBLIC;

-- 3. The collection monitor serves every organization on the installation.
CREATE OR REPLACE FUNCTION public.monitored_organizations()
RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT id FROM public.organizations ORDER BY id
$$;
REVOKE ALL ON FUNCTION public.monitored_organizations() FROM PUBLIC;

DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='complyos_app') THEN
   GRANT EXECUTE ON FUNCTION public.device_known(text) TO complyos_app;
 END IF;
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='complyos_worker') THEN
   GRANT EXECUTE ON FUNCTION public.monitored_organizations() TO complyos_worker;
 END IF;
END $$;
