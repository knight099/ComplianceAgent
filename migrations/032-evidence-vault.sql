-- Evidence vault: a per-organization hash chain over every piece of evidence, decision and
-- administrative change. Each entry hashes the record's content and the previous entry, so a
-- changed, removed or reordered record breaks the chain. Signed checkpoints seal the head.
CREATE TABLE IF NOT EXISTS evidence_ledger (
  organization_id text NOT NULL,
  seq bigint NOT NULL,
  source_table text NOT NULL,
  source_key text NOT NULL,
  operation text NOT NULL CHECK (operation IN ('insert','update','backfill')),
  payload_sha256 text NOT NULL,
  snapshot jsonb,               -- kept for records that change later (removal workflow)
  prev_hash text NOT NULL,
  entry_hash text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, seq)
);
CREATE TABLE IF NOT EXISTS ledger_checkpoints (
  organization_id text NOT NULL,
  seq bigint NOT NULL,
  head_hash text NOT NULL,
  signature text NOT NULL,
  key_id text NOT NULL,
  signed_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, seq, key_id)
);
ALTER TABLE evidence_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence_ledger FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger_checkpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_checkpoints FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ledger_scope ON evidence_ledger;
CREATE POLICY ledger_scope ON evidence_ledger FOR SELECT TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''));
DROP POLICY IF EXISTS checkpoint_scope ON ledger_checkpoints;
CREATE POLICY checkpoint_scope ON ledger_checkpoints TO complyos_assessment
 USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
 WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''));
GRANT SELECT ON evidence_ledger TO complyos_assessment;   -- written only by the trigger below
GRANT SELECT, INSERT ON ledger_checkpoints TO complyos_assessment;


CREATE OR REPLACE FUNCTION public.ledger_append(org text, tbl text, key text, op text, payload jsonb, keep boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp SET timezone = 'UTC' AS $$
DECLARE
  last record;
  next_seq bigint;
  prev text;
  body_hash text := encode(sha256(convert_to(payload::text, 'UTF8')), 'hex');
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('complyos-ledger:' || org, 0));
  SELECT seq, entry_hash INTO last FROM evidence_ledger WHERE organization_id = org ORDER BY seq DESC LIMIT 1;
  next_seq := coalesce(last.seq, 0) + 1;
  prev := coalesce(last.entry_hash, repeat('0', 64));
  INSERT INTO evidence_ledger(organization_id, seq, source_table, source_key, operation, payload_sha256, snapshot, prev_hash, entry_hash)
  VALUES (org, next_seq, tbl, key, op, body_hash, CASE WHEN keep THEN payload END, prev,
          encode(sha256(convert_to(prev || '|' || next_seq || '|' || tbl || '|' || key || '|' || op || '|' || body_hash, 'UTF8')), 'hex'));
END $$;
REVOKE ALL ON FUNCTION public.ledger_append(text,text,text,text,jsonb,boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.ledger_record() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp SET timezone = 'UTC' AS $$
DECLARE
  rec jsonb := to_jsonb(NEW);
  keep boolean := TG_ARGV[0] = 'snapshot';
BEGIN
  PERFORM public.ledger_append(NEW.organization_id, TG_TABLE_NAME, coalesce(rec->>'id', rec->>'event_id'),
    lower(TG_OP), rec, keep);
  RETURN NULL;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['collected_evidence','access_reviews','leaver_access_reports','sharing_reviews',
                           'audit_reports','audit_plans','admin_events','ai_activity','incident_activity'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS ledger_insert ON %I', t);
    EXECUTE format('CREATE TRIGGER ledger_insert AFTER INSERT ON %I FOR EACH ROW EXECUTE FUNCTION public.ledger_record(%L)', t, 'hash');
  END LOOP;
  -- Removals change state over time: every version is recorded with a snapshot.
  DROP TRIGGER IF EXISTS ledger_change ON access_removals;
  CREATE TRIGGER ledger_change AFTER INSERT OR UPDATE ON access_removals FOR EACH ROW EXECUTE FUNCTION public.ledger_record('snapshot');
END $$;

-- Append-only: nothing may update or delete hashed evidence tables' rows through the app roles.
REVOKE UPDATE, DELETE ON evidence_ledger, ledger_checkpoints FROM PUBLIC;

-- One-time backfill of records that existed before the vault (ordered by table, then key).
DO $$
DECLARE t text; r record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM evidence_ledger) THEN
    SET LOCAL timezone = 'UTC';
    FOREACH t IN ARRAY ARRAY['collected_evidence','access_reviews','leaver_access_reports','sharing_reviews',
                             'audit_reports','audit_plans','admin_events','ai_activity','incident_activity','access_removals'] LOOP
      FOR r IN EXECUTE format('SELECT organization_id AS org, to_jsonb(x) AS rec FROM %I x ORDER BY organization_id, to_jsonb(x)->>%L, to_jsonb(x)->>%L',
                              t, 'id', 'event_id') LOOP
        PERFORM public.ledger_append(r.org, t, coalesce(r.rec->>'id', r.rec->>'event_id'), 'backfill', r.rec, t = 'access_removals');
      END LOOP;
    END LOOP;
  END IF;
END $$;
