-- Self-service administration functions, limited to the caller's organization.
DROP FUNCTION IF EXISTS public.authenticate_identity(text,text,text);
CREATE FUNCTION public.authenticate_identity(
 credential_kind text, credential_hash text, operator_name text
) RETURNS TABLE(name text, source text, ai_enabled boolean, organization_id text, role text, can_approve boolean, executor boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
 SELECT i.name, i.source, i.ai_enabled, i.organization_id, i.role, i.can_approve, i.executor
 FROM public.access_identities AS i
 WHERE i.secret_hash = credential_hash AND i.kind = credential_kind
   AND i.revoked_at IS NULL
   AND ((credential_kind = 'operator' AND i.name = operator_name)
        OR (credential_kind = 'relay' AND operator_name IS NULL))
$$;
REVOKE ALL ON FUNCTION public.authenticate_identity(text,text,text) FROM PUBLIC;
DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='complyos_app') THEN
   GRANT EXECUTE ON FUNCTION public.authenticate_identity(text,text,text) TO complyos_app;
 END IF;
END $$;

CREATE OR REPLACE FUNCTION public.org_identities()
RETURNS TABLE(kind text, name text, source text, role text, can_approve boolean, executor boolean,
              created_at timestamptz, created_by text, revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
 SELECT kind, name, source, role, can_approve, executor, created_at, created_by, revoked_at
 FROM public.access_identities
 WHERE organization_id = nullif(current_setting('complyos.organization_id', true), '')
 ORDER BY kind, revoked_at IS NOT NULL, name
$$;

CREATE OR REPLACE FUNCTION public.org_issue_identity(
 p_kind text, p_name text, p_source text, p_role text, p_can_approve boolean, p_executor boolean,
 p_secret_hash text, p_created_by text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE org text := nullif(current_setting('complyos.organization_id', true), '');
BEGIN
 IF org IS NULL THEN RAISE EXCEPTION 'organization required'; END IF;
 IF p_kind NOT IN ('operator','relay') OR p_name !~ '^[A-Za-z0-9_.-]{1,80}$' OR p_secret_hash !~ '^[a-f0-9]{64}$' THEN
   RAISE EXCEPTION 'invalid identity' USING ERRCODE = '22023';
 END IF;
 IF p_kind = 'operator' AND (p_source IS NOT NULL OR p_role NOT IN ('reviewer','analyst','admin') OR p_executor) THEN
   RAISE EXCEPTION 'invalid operator' USING ERRCODE = '22023';
 END IF;
 IF p_kind = 'relay' AND (p_source IS NULL OR length(p_source) NOT BETWEEN 1 AND 200 OR p_role IS NOT NULL OR p_can_approve) THEN
   RAISE EXCEPTION 'invalid relay' USING ERRCODE = '22023';
 END IF;
 INSERT INTO public.access_identities(kind,name,source,secret_hash,ai_enabled,organization_id,role,can_approve,executor,created_by)
 VALUES (p_kind, p_name, p_source, p_secret_hash, p_kind = 'operator' AND p_role <> 'reviewer', org, p_role,
         coalesce(p_can_approve,false), coalesce(p_executor,false), p_created_by);
END $$;

CREATE OR REPLACE FUNCTION public.org_update_operator(p_name text, p_role text, p_can_approve boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE org text := nullif(current_setting('complyos.organization_id', true), ''); n int;
BEGIN
 IF p_role NOT IN ('reviewer','analyst','admin') THEN RAISE EXCEPTION 'invalid role' USING ERRCODE = '22023'; END IF;
 UPDATE public.access_identities SET role = p_role, ai_enabled = p_role <> 'reviewer', can_approve = coalesce(p_can_approve, false)
  WHERE kind='operator' AND name=p_name AND organization_id=org AND revoked_at IS NULL;
 GET DIAGNOSTICS n = ROW_COUNT;
 RETURN n = 1;
END $$;

CREATE OR REPLACE FUNCTION public.org_revoke_identity(p_kind text, p_name text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE org text := nullif(current_setting('complyos.organization_id', true), ''); n int;
BEGIN
 UPDATE public.access_identities SET revoked_at = now()
  WHERE kind=p_kind AND name=p_name AND organization_id=org AND revoked_at IS NULL;
 GET DIAGNOSTICS n = ROW_COUNT;
 RETURN n = 1;
END $$;

REVOKE ALL ON FUNCTION public.org_identities(), public.org_issue_identity(text,text,text,text,boolean,boolean,text,text),
  public.org_update_operator(text,text,boolean), public.org_revoke_identity(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.org_identities(), public.org_issue_identity(text,text,text,text,boolean,boolean,text,text),
  public.org_update_operator(text,text,boolean), public.org_revoke_identity(text,text) TO complyos_assessment;

-- Administrative changes are recorded.
CREATE TABLE IF NOT EXISTS admin_events (
  organization_id text NOT NULL REFERENCES organizations(id),
  id bigserial,
  actor text NOT NULL,
  action text NOT NULL,
  target text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}',
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id)
);
ALTER TABLE admin_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS admin_events_scope ON admin_events;
CREATE POLICY admin_events_scope ON admin_events TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT ON admin_events TO complyos_assessment;
GRANT USAGE ON SEQUENCE admin_events_id_seq TO complyos_assessment;
