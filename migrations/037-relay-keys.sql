-- Key-based relay enrollment: a relay generates an Ed25519 key pair on its own host and
-- registers only the public key with a one-time enrollment token. Requests are signed.
CREATE TABLE IF NOT EXISTS relay_enrollment_tokens (
  organization_id text NOT NULL REFERENCES organizations(id),
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  relay_name text NOT NULL,
  source text NOT NULL,
  executor boolean NOT NULL DEFAULT false,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE TABLE IF NOT EXISTS relay_keys (
  key_id text PRIMARY KEY CHECK (key_id ~ '^[a-f0-9]{32}$'),
  organization_id text NOT NULL REFERENCES organizations(id),
  relay_name text NOT NULL,
  public_key text NOT NULL,
  hostname text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz
);
CREATE TABLE IF NOT EXISTS relay_nonces (
  key_id text NOT NULL,
  nonce text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (key_id, nonce)
);
ALTER TABLE relay_enrollment_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE relay_enrollment_tokens FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS enrollment_scope ON relay_enrollment_tokens;
CREATE POLICY enrollment_scope ON relay_enrollment_tokens TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, INSERT ON relay_enrollment_tokens TO complyos_assessment;
ALTER TABLE relay_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE relay_keys FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS relay_keys_scope ON relay_keys;
CREATE POLICY relay_keys_scope ON relay_keys TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT, UPDATE ON relay_keys TO complyos_assessment;
ALTER TABLE relay_nonces ENABLE ROW LEVEL SECURITY;
ALTER TABLE relay_nonces FORCE ROW LEVEL SECURITY;

-- Enrollment happens before the relay has an identity, so it runs as a definer function.
CREATE OR REPLACE FUNCTION public.relay_enroll(p_token_hash text, p_key_id text, p_public_key text, p_hostname text, p_secret_hash text)
RETURNS TABLE(organization_id text, relay_name text, source text, executor boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t record;
BEGIN
  SELECT * INTO t FROM public.relay_enrollment_tokens WHERE token_hash = p_token_hash FOR UPDATE;
  IF t IS NULL OR t.used_at IS NOT NULL OR t.expires_at < now() THEN
    RAISE EXCEPTION 'enrollment token invalid, used or expired' USING ERRCODE = '28000';
  END IF;
  UPDATE public.relay_enrollment_tokens SET used_at = now() WHERE token_hash = p_token_hash;
  INSERT INTO public.access_identities(kind,name,source,secret_hash,ai_enabled,organization_id,executor,created_by)
  VALUES ('relay', t.relay_name, t.source, p_secret_hash, false, t.organization_id, t.executor, 'enrollment:' || t.created_by);
  INSERT INTO public.relay_keys(key_id, organization_id, relay_name, public_key, hostname)
  VALUES (p_key_id, t.organization_id, t.relay_name, p_public_key, left(p_hostname, 200));
  INSERT INTO public.admin_events(organization_id, actor, action, target, detail)
  VALUES (t.organization_id, 'enrollment:' || t.created_by, 'enroll_relay', t.relay_name, jsonb_build_object('source', t.source, 'key_id', p_key_id, 'hostname', p_hostname));
  RETURN QUERY SELECT t.organization_id, t.relay_name, t.source, t.executor;
END $$;

-- Looks up an active relay by key ID and consumes a request nonce (replay protection).
CREATE OR REPLACE FUNCTION public.authenticate_relay_key(p_key_id text, p_nonce text)
RETURNS TABLE(name text, source text, ai_enabled boolean, organization_id text, role text, can_approve boolean, executor boolean, public_key text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  DELETE FROM public.relay_nonces WHERE expires_at < now();
  INSERT INTO public.relay_nonces(key_id, nonce, expires_at) VALUES (p_key_id, p_nonce, now() + interval '10 minutes')
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN; END IF;   -- nonce already used: replay
  RETURN QUERY
  SELECT i.name, i.source, i.ai_enabled, i.organization_id, i.role, i.can_approve, i.executor, k.public_key
  FROM public.relay_keys k
  JOIN public.access_identities i ON i.kind = 'relay' AND i.name = k.relay_name AND i.organization_id = k.organization_id
  WHERE k.key_id = p_key_id AND k.revoked_at IS NULL AND i.revoked_at IS NULL;
END $$;
REVOKE ALL ON FUNCTION public.relay_enroll(text,text,text,text,text), public.authenticate_relay_key(text,text) FROM PUBLIC;
DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='complyos_app') THEN
   GRANT EXECUTE ON FUNCTION public.relay_enroll(text,text,text,text,text), public.authenticate_relay_key(text,text) TO complyos_app;
 END IF;
END $$;
DROP TRIGGER IF EXISTS ledger_change ON relay_enrollment_tokens;
