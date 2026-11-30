import { collectionHealth } from "./collection-health.mjs";
import { organizationTransaction } from "./store.mjs";

// Caller holds a transaction. Serialize sweeps before collecting their evidence.
export async function evaluateAlerts(client, organization = "installation") {
  const lock = await client.query("SELECT id FROM organizations WHERE id=$1 FOR UPDATE", [organization]);
  if (!lock.rows.length) throw Error("Unknown monitor organization");
  const sources = await collectionHealth(client, organization);
  for (const row of sources) {
    const { source, assessment_id: id } = row;
    for (const condition of ["freshness", "database"]) {
      const freshness = condition === "freshness";
      const triggered = freshness
        ? row.freshness !== "Current"
        : row.failed > 0;
      if (triggered) {
        const detail = freshness
          ? row.freshness
          : row.failed + " database checks failed";
        const {
          rows: [alert],
        } = await client.query(
          `INSERT INTO collection_alerts(source,condition,detail,opening_assessment,last_assessment,organization_id)
      VALUES($1,$2,$3,$4,$4,$5) ON CONFLICT(organization_id,source,condition) WHERE resolved_at IS NULL AND condition IN ('freshness','database')
      DO UPDATE SET detail=excluded.detail,last_assessment=excluded.last_assessment RETURNING id`,
          [source, condition, detail, id, organization],
        );
        if (!freshness)
          await client.query(
            `INSERT INTO collection_alert_checks
      SELECT $1,employee_id,resource,role_name FROM assessment_results
      WHERE assessment_id=$2 AND decision='UNKNOWN' AND evidence->>'reason'='PostgreSQL collection failed'
      ON CONFLICT DO NOTHING`,
            [alert.id, id],
          );
      } else if (
        row.freshness === "Current" &&
        (freshness || (row.evaluated > 0 && row.unknown === 0))
      ) {
        // A clock catching up or a narrower collection alone cannot prove recovery.
        await client.query(
          `UPDATE collection_alerts a SET resolved_at=now(),recovery_assessment=$3
      WHERE organization_id=$4 AND source=$1 AND condition=$2 AND resolved_at IS NULL AND last_assessment IS DISTINCT FROM $3::uuid
      AND ($2='freshness' OR NOT EXISTS (
        SELECT 1 FROM collection_alert_checks old WHERE old.alert_id=a.id
        AND NOT EXISTS (SELECT 1 FROM assessment_results fresh WHERE fresh.assessment_id=$3
          AND fresh.employee_id=old.employee_id AND fresh.resource=old.resource AND fresh.role_name=old.role_name
          AND fresh.decision<>'UNKNOWN')
      ))`,
          [source, condition, id, organization],
        );
      }
    }
  }
  await client.query(
    "INSERT INTO organization_monitor VALUES($1,clock_timestamp()) ON CONFLICT(organization_id) DO UPDATE SET last_success=excluded.last_success",
    [organization],
  );
}
export async function sweep(destination = null, organization = "installation") {
  return organizationTransaction("monitor", organization, async client => {
    if (destination)
      await client.query(
        "SELECT set_config('complyos.webhook_destination',$1,true)",
        [destination],
      );
    await evaluateAlerts(client, organization);
    // Share the tenant sweep lock and signed-outbox transaction with collection alerts.
    await client.query(`WITH candidates AS MATERIALIZED (
        SELECT * FROM public.verification_notification_state() WHERE organization_id=$1
      ), opened AS (
        INSERT INTO collection_alerts(organization_id,source,condition,detail,proposal_id,recipient)
        SELECT organization_id,source,'verification_overdue','Independent verification overdue',proposal_id,recipient
        FROM candidates WHERE due_at<=statement_timestamp() AND (result IS NULL OR result='inconclusive')
        ON CONFLICT DO NOTHING
      )
      UPDATE collection_alerts a SET resolved_at=statement_timestamp(),verification_review=c.review_id,
        detail=CASE c.result WHEN 'access_remains' THEN 'Independent review found remaining access'
                             ELSE 'Independent review verified removal' END
      FROM candidates c WHERE a.organization_id=c.organization_id AND a.proposal_id=c.proposal_id
        AND a.condition='verification_overdue' AND a.resolved_at IS NULL
        AND c.result IN ('verified_removed','access_remains')`,[organization]);
  });
}
export async function alerts(db, organization = "installation") {
  const {
    rows: [row],
  } =
    await db.query(`SELECT (SELECT last_success FROM organization_monitor WHERE organization_id=$1) AS checked_at,
   coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.opened_at DESC,a.id DESC) FROM collection_alerts a WHERE organization_id=$1 AND resolved_at IS NULL),'[]') AS open,
   coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.resolved_at DESC,r.id DESC) FROM
   (SELECT * FROM collection_alerts WHERE organization_id=$1 AND resolved_at IS NOT NULL ORDER BY resolved_at DESC,id DESC LIMIT 20) r),'[]') AS recent`, [organization]);
  return row;
}
