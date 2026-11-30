-- Look up an active relay key's public key without recording the request's nonce, so the
-- signature is checked before any replay-protection state is written.
CREATE OR REPLACE FUNCTION public.relay_public_key(p_key_id text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT k.public_key FROM public.relay_keys k
  JOIN public.access_identities i ON i.kind = 'relay' AND i.name = k.relay_name AND i.organization_id = k.organization_id
  WHERE k.key_id = p_key_id AND k.revoked_at IS NULL AND i.revoked_at IS NULL
$$;
REVOKE ALL ON FUNCTION public.relay_public_key(text) FROM PUBLIC;
DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='complyos_app') THEN
   GRANT EXECUTE ON FUNCTION public.relay_public_key(text) TO complyos_app;
 END IF;
END $$;
