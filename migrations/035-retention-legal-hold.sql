-- Evidence retention and legal hold.
-- Records older than the organization's retention period are deleted by a scheduled job,
-- except anything under an active legal hold. Each deletion is written to the evidence vault
-- as a 'purge' entry first, so verification can tell authorized deletion from tampering.
ALTER TABLE evidence_ledger DROP CONSTRAINT IF EXISTS evidence_ledger_operation_check;
ALTER TABLE evidence_ledger ADD CONSTRAINT evidence_ledger_operation_check CHECK (operation IN ('insert','update','backfill','purge'));

CREATE TABLE IF NOT EXISTS retention_policies (
  organization_id text NOT NULL REFERENCES organizations(id),
  category text NOT NULL CHECK (category IN ('laptop_and_device_evidence','database_access_reviews','leaver_checks','sharing_reviews','ai_activity')),
  days integer NOT NULL CHECK (days BETWEEN 30 AND 3650),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, category)
);
CREATE TABLE IF NOT EXISTS legal_holds (
  organization_id text NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  reason text NOT NULL CHECK (length(reason) <= 2000),
  scope text NOT NULL CHECK (scope = 'all' OR scope ~ '^(employee|source):.{1,200}$'),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  released_by text,
  released_at timestamptz,
  PRIMARY KEY (organization_id, id)
);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['retention_policies','legal_holds'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format($p$CREATE POLICY %I ON %I TO complyos_assessment, complyos_monitor
      USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
      WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''))$p$, t || '_scope', t);
    EXECUTE format('DROP TRIGGER IF EXISTS ledger_change ON %I', t);
    EXECUTE format('CREATE TRIGGER ledger_change AFTER INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION public.ledger_record(%L)', t, 'snapshot');
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON retention_policies, legal_holds TO complyos_assessment;
GRANT DELETE ON retention_policies TO complyos_assessment;   -- removing a period means keep forever
GRANT SELECT ON retention_policies, legal_holds TO complyos_monitor;
-- retention_policies has no id column; key its vault entries by category.
CREATE OR REPLACE FUNCTION public.ledger_record() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp SET timezone = 'UTC' AS $$
DECLARE
  rec jsonb := to_jsonb(NEW);
  keep boolean := TG_ARGV[0] = 'snapshot';
BEGIN
  PERFORM public.ledger_append(NEW.organization_id, TG_TABLE_NAME, coalesce(rec->>'id', rec->>'event_id', rec->>'name', rec->>'category'),
    lower(TG_OP), rec, keep);
  RETURN NULL;
END $$;

-- Deletes (or with p_dry_run only counts) expired records for the caller's organization.
CREATE OR REPLACE FUNCTION public.retention_purge(p_dry_run boolean, p_actor text)
RETURNS TABLE(category text, expired integer, held integer, referenced integer, purged integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp SET timezone = 'UTC' AS $$
DECLARE
  org text := nullif(current_setting('complyos.organization_id', true), '');
  spec record; r record; holds text[]; is_held boolean; n_exp int; n_held int; n_ref int; n_purged int;
BEGIN
  IF org IS NULL THEN RAISE EXCEPTION 'organization required'; END IF;
  SELECT coalesce(array_agg(h.scope), '{}') INTO holds FROM legal_holds h WHERE h.organization_id = org AND h.released_at IS NULL;
  FOR spec IN
    SELECT p.category, p.days, m.tbl, m.time_col, m.key_col, m.source_col
    FROM retention_policies p
    JOIN (VALUES ('laptop_and_device_evidence','collected_evidence','received_at','id',NULL),
                 ('database_access_reviews','access_reviews','observed_at','id','source'),
                 ('leaver_checks','leaver_access_reports','observed_at','id','source'),
                 ('sharing_reviews','sharing_reviews','observed_at','id','source'),
                 ('ai_activity','ai_activity','recorded_at','id',NULL)) AS m(cat, tbl, time_col, key_col, source_col)
      ON m.cat = p.category
    WHERE p.organization_id = org
  LOOP
    n_exp := 0; n_held := 0; n_ref := 0; n_purged := 0;
    FOR r IN EXECUTE format('SELECT %I::text AS k, %s AS src, to_jsonb(x)::text AS body FROM %I x WHERE organization_id = $1 AND %I < now() - make_interval(days => $2)',
                            spec.key_col, coalesce(quote_ident(spec.source_col), 'NULL::text'), spec.tbl, spec.time_col)
             USING org, spec.days
    LOOP
      n_exp := n_exp + 1;
      is_held := 'all' = ANY(holds)
        OR (r.src IS NOT NULL AND ('source:' || r.src) = ANY(holds))
        OR EXISTS (SELECT 1 FROM unnest(holds) s WHERE s LIKE 'employee:%' AND position(to_jsonb(substr(s, 10))::text IN r.body) > 0);
      IF is_held THEN n_held := n_held + 1; CONTINUE; END IF;
      IF p_dry_run THEN n_purged := n_purged + 1; CONTINUE; END IF;
      BEGIN
        EXECUTE format('DELETE FROM %I WHERE organization_id = $1 AND %I::text = $2', spec.tbl, spec.key_col) USING org, r.k;
        PERFORM public.ledger_append(org, spec.tbl, r.k, 'purge',
          jsonb_build_object('category', spec.category, 'retention_days', spec.days, 'purged_by', p_actor, 'purged_at', now()), true);
        n_purged := n_purged + 1;
      EXCEPTION WHEN foreign_key_violation THEN
        n_ref := n_ref + 1;   -- still needed by an incident or removal; kept
      END;
    END LOOP;
    category := spec.category; expired := n_exp; held := n_held; referenced := n_ref; purged := n_purged;
    RETURN NEXT;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.retention_purge(boolean,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.retention_purge(boolean,text) TO complyos_assessment, complyos_monitor;
