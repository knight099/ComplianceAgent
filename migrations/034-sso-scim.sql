-- SAML single sign-on sessions and SCIM user provisioning.
-- Login names may now be email addresses, which identity providers use.
ALTER TABLE access_identities ADD COLUMN IF NOT EXISTS scim_id uuid UNIQUE;
ALTER TABLE access_identities ADD COLUMN IF NOT EXISTS external_id text;
ALTER TABLE access_identities ADD COLUMN IF NOT EXISTS display_name text;

-- Browser sessions created after a verified SAML sign-in. Only the hash of the cookie is stored.
CREATE TABLE IF NOT EXISTS operator_sessions (
  id_hash text PRIMARY KEY CHECK (id_hash ~ '^[a-f0-9]{64}$'),
  organization_id text NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
ALTER TABLE operator_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE operator_sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sessions_scope ON operator_sessions;
CREATE POLICY sessions_scope ON operator_sessions TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT, UPDATE ON operator_sessions TO complyos_assessment;

-- Replay protection and request tracking for SAML.
CREATE TABLE IF NOT EXISTS saml_cache (
  organization_id text NOT NULL REFERENCES organizations(id),
  key text NOT NULL,
  value text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (organization_id, key)
);
ALTER TABLE saml_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE saml_cache FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS saml_cache_scope ON saml_cache;
CREATE POLICY saml_cache_scope ON saml_cache TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT, UPDATE, DELETE ON saml_cache TO complyos_assessment;

-- SCIM bearer tokens (hash only), one or more per organization.
CREATE TABLE IF NOT EXISTS scim_tokens (
  organization_id text NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  PRIMARY KEY (organization_id, name)
);
ALTER TABLE scim_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE scim_tokens FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS scim_tokens_scope ON scim_tokens;
CREATE POLICY scim_tokens_scope ON scim_tokens TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT, UPDATE ON scim_tokens TO complyos_assessment;

-- Pre-authentication lookups (the caller's organization is not known yet).
CREATE OR REPLACE FUNCTION public.authenticate_session(p_hash text)
RETURNS TABLE(name text, source text, ai_enabled boolean, organization_id text, role text, can_approve boolean, executor boolean, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
 SELECT i.name, i.source, i.ai_enabled, i.organization_id, i.role, i.can_approve, i.executor, s.expires_at
 FROM public.operator_sessions s
 JOIN public.access_identities i ON i.kind = 'operator' AND i.name = s.name AND i.organization_id = s.organization_id
 WHERE s.id_hash = p_hash AND s.revoked_at IS NULL AND s.expires_at > now() AND i.revoked_at IS NULL
$$;
CREATE OR REPLACE FUNCTION public.authenticate_scim(p_hash text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
 SELECT organization_id FROM public.scim_tokens WHERE token_hash = p_hash AND revoked_at IS NULL
$$;
REVOKE ALL ON FUNCTION public.authenticate_session(text), public.authenticate_scim(text) FROM PUBLIC;
DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='complyos_app') THEN
   GRANT EXECUTE ON FUNCTION public.authenticate_session(text), public.authenticate_scim(text) TO complyos_app;
 END IF;
END $$;

-- SCIM user management, limited to the caller's organization.
CREATE OR REPLACE FUNCTION public.scim_users(p_id uuid, p_user_name text)
RETURNS TABLE(scim_id uuid, name text, external_id text, display_name text, role text, can_approve boolean, active boolean, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
 SELECT scim_id, name, external_id, display_name, role, can_approve, revoked_at IS NULL, created_at
 FROM public.access_identities
 WHERE kind = 'operator' AND scim_id IS NOT NULL
   AND organization_id = nullif(current_setting('complyos.organization_id', true), '')
   AND (p_id IS NULL OR scim_id = p_id) AND (p_user_name IS NULL OR lower(name) = lower(p_user_name))
 ORDER BY created_at, name
$$;

CREATE OR REPLACE FUNCTION public.scim_upsert_user(
 p_id uuid, p_user_name text, p_external_id text, p_display_name text, p_role text, p_can_approve boolean,
 p_active boolean, p_secret_hash text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE org text := nullif(current_setting('complyos.organization_id', true), ''); found uuid;
BEGIN
 IF org IS NULL THEN RAISE EXCEPTION 'organization required'; END IF;
 IF p_user_name !~ '^[A-Za-z0-9_.@+-]{1,120}$' OR p_role NOT IN ('reviewer','analyst','admin') THEN
   RAISE EXCEPTION 'invalid user' USING ERRCODE = '22023';
 END IF;
 IF p_id IS NULL THEN
   INSERT INTO public.access_identities(kind,name,secret_hash,ai_enabled,organization_id,role,can_approve,scim_id,external_id,display_name,created_by,revoked_at)
   VALUES ('operator', p_user_name, p_secret_hash, p_role <> 'reviewer', org, p_role, coalesce(p_can_approve,false),
           gen_random_uuid(), p_external_id, p_display_name, 'scim', CASE WHEN p_active THEN NULL ELSE now() END)
   RETURNING scim_id INTO found;
   RETURN found;
 END IF;
 UPDATE public.access_identities SET name = p_user_name, external_id = p_external_id, display_name = p_display_name,
   role = p_role, ai_enabled = p_role <> 'reviewer', can_approve = coalesce(p_can_approve,false),
   revoked_at = CASE WHEN p_active THEN NULL WHEN revoked_at IS NULL THEN now() ELSE revoked_at END
 WHERE scim_id = p_id AND organization_id = org AND kind = 'operator'
 RETURNING scim_id INTO found;
 IF NOT p_active THEN UPDATE public.operator_sessions SET revoked_at = now()
   WHERE organization_id = org AND name = p_user_name AND revoked_at IS NULL; END IF;
 RETURN found;
END $$;

-- Single sign-on may create an operator the first time a person signs in (SAML_JIT_ROLE).
CREATE OR REPLACE FUNCTION public.sso_provision(p_user_name text, p_role text, p_secret_hash text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE org text := nullif(current_setting('complyos.organization_id', true), '');
BEGIN
 IF org IS NULL OR p_user_name !~ '^[A-Za-z0-9_.@+-]{1,120}$' OR p_role NOT IN ('reviewer','analyst') THEN
   RAISE EXCEPTION 'invalid provisioning' USING ERRCODE = '22023';
 END IF;
 INSERT INTO public.access_identities(kind,name,secret_hash,ai_enabled,organization_id,role,created_by)
 VALUES ('operator', p_user_name, p_secret_hash, p_role <> 'reviewer', org, p_role, 'sso')
 ON CONFLICT (kind, name) DO NOTHING;
END $$;

-- Self-service issuing accepts email-style names too.
CREATE OR REPLACE FUNCTION public.org_issue_identity(
 p_kind text, p_name text, p_source text, p_role text, p_can_approve boolean, p_executor boolean,
 p_secret_hash text, p_created_by text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE org text := nullif(current_setting('complyos.organization_id', true), '');
BEGIN
 IF org IS NULL THEN RAISE EXCEPTION 'organization required'; END IF;
 IF p_kind NOT IN ('operator','relay') OR p_name !~ '^[A-Za-z0-9_.@+-]{1,120}$' OR p_secret_hash !~ '^[a-f0-9]{64}$' THEN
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

REVOKE ALL ON FUNCTION public.scim_users(uuid,text), public.scim_upsert_user(uuid,text,text,text,text,boolean,boolean,text),
  public.sso_provision(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.scim_users(uuid,text), public.scim_upsert_user(uuid,text,text,text,text,boolean,boolean,text),
  public.sso_provision(text,text,text) TO complyos_assessment;

-- Sign-ins and SCIM changes are part of the evidence vault.
CREATE OR REPLACE FUNCTION public.ledger_record() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp SET timezone = 'UTC' AS $$
DECLARE
  rec jsonb := to_jsonb(NEW);
  keep boolean := TG_ARGV[0] = 'snapshot';
BEGIN
  PERFORM public.ledger_append(NEW.organization_id, TG_TABLE_NAME, coalesce(rec->>'id', rec->>'event_id', rec->>'name'),
    lower(TG_OP), rec, keep);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS ledger_change ON scim_tokens;
CREATE TRIGGER ledger_change AFTER INSERT OR UPDATE ON scim_tokens FOR EACH ROW EXECUTE FUNCTION public.ledger_record('snapshot');
