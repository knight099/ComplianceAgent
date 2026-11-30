-- Expose just the routing and verification metadata to the monitor. This function's
-- restricted owner reads the underlying rows under the current tenant's RLS.
CREATE OR REPLACE FUNCTION public.verification_notification_state()
RETURNS TABLE(organization_id text,proposal_id uuid,source text,recipient text,due_at timestamptz,result text,review_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
SELECT x.organization_id,x.proposal_id,x.source,x.requested_by AS recipient,
       x.finished_at+interval '15 minutes' AS due_at,v.result,v.review_id
FROM public.grant_executions x LEFT JOIN public.grant_verification_results v
 ON v.organization_id=x.organization_id AND v.proposal_id=x.proposal_id
WHERE x.organization_id=nullif(current_setting('complyos.organization_id',true),'')
 AND x.state='awaiting_verification'
$$;
ALTER FUNCTION public.verification_notification_state() OWNER TO complyos_assessment;
REVOKE ALL ON FUNCTION public.verification_notification_state() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verification_notification_state() TO complyos_monitor;

ALTER TABLE collection_alerts ADD COLUMN IF NOT EXISTS proposal_id uuid;
ALTER TABLE collection_alerts ADD COLUMN IF NOT EXISTS recipient text;
ALTER TABLE collection_alerts ADD COLUMN IF NOT EXISTS verification_review text;
ALTER TABLE collection_alerts DROP CONSTRAINT IF EXISTS collection_alerts_condition_check;
ALTER TABLE collection_alerts ADD CONSTRAINT collection_alerts_condition_check CHECK (
 (condition IN ('freshness','database') AND proposal_id IS NULL AND recipient IS NULL)
 OR (condition='verification_overdue' AND proposal_id IS NOT NULL AND recipient IS NOT NULL)
);

DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='collection_alerts'::regclass AND conname='verification_proposal_scope') THEN
   ALTER TABLE collection_alerts ADD CONSTRAINT verification_proposal_scope FOREIGN KEY (organization_id,proposal_id)
     REFERENCES grant_executions(organization_id,proposal_id);
   DROP INDEX collection_alert_active_org;
   CREATE UNIQUE INDEX collection_alert_active_org ON collection_alerts(organization_id,source,condition)
     WHERE resolved_at IS NULL AND condition IN ('freshness','database');
 END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS verification_alert_open ON collection_alerts(organization_id,proposal_id)
 WHERE resolved_at IS NULL AND condition='verification_overdue';

CREATE OR REPLACE FUNCTION enrich_verification_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.payload->>'condition'='verification_overdue' THEN
   SELECT NEW.payload || jsonb_build_object('recipient',a.recipient,'proposalId',a.proposal_id,
     'verificationReview',a.verification_review) INTO NEW.payload
   FROM collection_alerts a WHERE a.id=NEW.alert_id;
 END IF;
 RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER verification_delivery BEFORE INSERT ON alert_deliveries
 FOR EACH ROW EXECUTE FUNCTION enrich_verification_delivery();
