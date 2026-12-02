-- Rate limits shared by every app replica. The key is a hash of the rule and the client address,
-- so client IP addresses are never stored. One atomic upsert per request.
CREATE TABLE IF NOT EXISTS rate_limits (
  key text PRIMARY KEY CHECK (key ~ '^[a-f0-9]{64}$'),
  count integer NOT NULL,
  window_end timestamptz NOT NULL
);
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limits FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.rate_hit(p_key text, p_seconds integer)
RETURNS TABLE(hits integer, reset_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p_key !~ '^[a-f0-9]{64}$' OR p_seconds NOT BETWEEN 1 AND 86400 THEN
    RAISE EXCEPTION 'invalid rate limit key' USING ERRCODE = '22023';
  END IF;
  -- Occasionally drop windows that ended long ago.
  IF random() < 0.01 THEN
    DELETE FROM public.rate_limits WHERE window_end < clock_timestamp() - interval '1 hour';
  END IF;
  RETURN QUERY
  INSERT INTO public.rate_limits AS r (key, count, window_end)
  VALUES (p_key, 1, clock_timestamp() + make_interval(secs => p_seconds))
  ON CONFLICT (key) DO UPDATE SET
    count = CASE WHEN r.window_end <= clock_timestamp() THEN 1 ELSE r.count + 1 END,
    window_end = CASE WHEN r.window_end <= clock_timestamp() THEN clock_timestamp() + make_interval(secs => p_seconds) ELSE r.window_end END
  RETURNING r.count, r.window_end;
END $$;
REVOKE ALL ON FUNCTION public.rate_hit(text, integer) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'complyos_app') THEN
    GRANT EXECUTE ON FUNCTION public.rate_hit(text, integer) TO complyos_app;
  END IF;
END $$;
