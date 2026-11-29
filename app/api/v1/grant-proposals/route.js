import { requireOperator } from "../../../../lib/auth.mjs";
import { organizationTransaction, scopedQuery } from "../../../../lib/store.mjs";

export const dynamic = "force-dynamic";
const individual = () => ["named","oidc"].includes(process.env.AUTH_MODE);
const reply = (body, status=200) => Response.json(body, {status,headers:{"Cache-Control":"no-store"}});
function mayDecide(operator) {
  try {
    const configured = JSON.parse(process.env.REMEDIATION_APPROVERS || "{}")[operator.organization_id];
    return individual() && Array.isArray(configured) && configured.includes(operator.name);
  } catch { return false; }
}

export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const {rows} = await scopedQuery("assessment",operator.organization_id,`
    SELECT p.*, r.source,r.report->'policy'->>'id' AS policy_id,r.report->'policy'->>'version' AS version,
      x.state AS execution_state,x.outcome,x.attempts,x.finished_at,verification.review_id AS verification_review,verification.result AS verification_result,
      EXISTS (SELECT FROM jsonb_array_elements(r.report->'rows') item WHERE item->>'employeeId'=p.employee AND item->'resource'=p.resource AND item->'evidence'->'grantTarget' ? 'tableOid') AS target_recorded,
      coalesce(d.decision,'pending') AS status,d.reviewer,d.decided_at,
      EXISTS (SELECT FROM actionable_grants g WHERE g.organization_id=p.organization_id
        AND g.review_id=p.review_id AND g.employee=p.employee AND g.resource=p.resource) AS current
    FROM grant_proposals p JOIN access_reviews r ON r.organization_id=p.organization_id AND r.id=p.review_id
    LEFT JOIN grant_decisions d ON d.organization_id=p.organization_id AND d.proposal_id=p.id
    LEFT JOIN grant_executions x ON x.organization_id=p.organization_id AND x.proposal_id=p.id
    LEFT JOIN LATERAL (
      SELECT coalesce(min(v.id) FILTER (WHERE item->>'observed'='read'),min(v.id)) AS review_id,
        CASE WHEN bool_and(coalesce(item->>'outcome'='AS_EXPECTED' AND item->>'observed'='none'
          AND obs->>'coverage'='observed' AND obs->>'observedAt'=v.report->>'observedAt'
          AND item->'evidence'->'grantTarget'=x.target,false)) THEN 'verified_removed'
          WHEN bool_or(item->>'observed'='read') THEN 'access_remains' ELSE 'inconclusive' END AS result
      FROM access_reviews v CROSS JOIN LATERAL jsonb_array_elements(v.report->'rows') item
      CROSS JOIN LATERAL jsonb_array_elements(item->'evidence'->'observations') obs
      WHERE x.state='awaiting_verification' AND v.organization_id=p.organization_id AND v.source=x.source
        AND v.submitted_by<>x.relay AND v.observed_at>x.finished_at AND v.observed_at<=statement_timestamp()
        AND v.report->'policy'->>'id'=r.report->'policy'->>'id' AND item->>'employeeId'=p.employee
        AND item->'resource'=p.resource AND item->>'databaseRole'=p.account AND obs->>'kind'='postgres.catalog-select'
      GROUP BY v.observed_at ORDER BY v.observed_at DESC LIMIT 1
    ) verification ON true
    WHERE p.organization_id=$1 ORDER BY p.created_at DESC,p.id`,[operator.organization_id]);
  return reply({can_propose:individual(), proposals:rows.map(p => ({...p,can_queue:mayDecide(operator) && p.status==="approved" && p.current && p.target_recorded && !p.execution_state,can_decide:mayDecide(operator) && p.proposer!==operator.name && p.status==="pending"}))});
}

export async function POST(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  if (!individual()) return reply("Individual operator sign-in required",403);
  if (req.headers.get("content-type")?.split(";")[0]!=="application/json") return reply("JSON required",415);
  let input;
  try {
    const chunks=[];
    let size=0;
    for await (const chunk of req.body || []) {
      size+=chunk.length;
      if (size>32768) return reply("Request too large",413);
      chunks.push(chunk);
    }
    input=JSON.parse(Buffer.concat(chunks));
  } catch { return reply("Invalid JSON",400); }
  const org=operator.organization_id;
  if (input?.action==="propose") {
    const {review,employee,resource}=input;
    const text = s => typeof s==="string" && s.trim() && !s.includes("\0");
    if (typeof review!=="string" || !/^[a-f0-9]{64}$/.test(review) || !text(employee) ||
        !Array.isArray(resource) || resource.length!==2 || !resource.every(text)) return reply("Invalid target",400);
    const params=[org,review,employee,JSON.stringify(resource),operator.name];
    return organizationTransaction("assessment",org,async client => {
      const inserted=await client.query(`INSERT INTO grant_proposals(organization_id,review_id,employee,resource,account,proposer)
        SELECT organization_id,review_id,employee,resource,account,$5 FROM actionable_grants
        WHERE organization_id=$1 AND review_id=$2 AND employee=$3 AND resource=$4
        ON CONFLICT DO NOTHING RETURNING id`,params);
      if (inserted.rowCount) return reply(inserted.rows[0],201);
      const existing=await client.query(`SELECT id FROM grant_proposals WHERE organization_id=$1 AND review_id=$2
        AND employee=$3 AND resource=$4`,params.slice(0,4));
      return existing.rowCount ? reply(existing.rows[0]) : reply("A current review confirming a direct table grant is required",409);
    });
  }
  if (input?.action==="queue") {
    if (!mayDecide(operator)) return reply("Remediation approver permission required",403);
    if (typeof input.id!=="string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.id)) return reply("Invalid proposal",400);
    return organizationTransaction("assessment",org,async client => {
      const params=[org,input.id,operator.name];
      const inserted=await client.query(`INSERT INTO grant_executions(organization_id,proposal_id,source,target,requested_by)
        SELECT p.organization_id,p.id,r.source,item->'evidence'->'grantTarget',$3
        FROM grant_proposals p JOIN grant_decisions d ON d.organization_id=p.organization_id AND d.proposal_id=p.id
        JOIN actionable_grants g ON g.organization_id=p.organization_id AND g.review_id=p.review_id AND g.employee=p.employee AND g.resource=p.resource AND g.account=p.account
        JOIN access_reviews r ON r.organization_id=p.organization_id AND r.id=p.review_id
        CROSS JOIN LATERAL jsonb_array_elements(r.report->'rows') item
        WHERE p.organization_id=$1 AND p.id=$2 AND d.decision='approved'
        AND item->>'employeeId'=p.employee AND item->'resource'=p.resource
        AND item->'evidence'->'grantTarget' ?& array['database','roleOid','tableOid']
        ON CONFLICT DO NOTHING RETURNING proposal_id`,params);
      if (inserted.rowCount) return reply({queued:true},201);
      const existing=await client.query("SELECT state FROM grant_executions WHERE organization_id=$1 AND proposal_id=$2",params.slice(0,2));
      return existing.rowCount ? reply(existing.rows[0]) : reply("Current approved evidence with a target fingerprint is required",409);
    });
  }
  if (!["approved","rejected"].includes(input?.action) || typeof input.id!=="string" ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.id)) return reply("Invalid decision",400);
  if (!mayDecide(operator)) return reply("Remediation approver permission required",403);
  return organizationTransaction("assessment",org,async client => {
    const params=[org,input.id,operator.name,input.action];
    const inserted=await client.query(`INSERT INTO grant_decisions(organization_id,proposal_id,reviewer,decision)
      SELECT organization_id,id,$3,$4 FROM grant_proposals p WHERE organization_id=$1 AND id=$2 AND proposer<>$3
      AND ($4='rejected' OR EXISTS (SELECT FROM actionable_grants g WHERE g.organization_id=p.organization_id
        AND g.review_id=p.review_id AND g.employee=p.employee AND g.resource=p.resource))
      ON CONFLICT DO NOTHING RETURNING decision`,params);
    if (inserted.rowCount) return reply(inserted.rows[0],201);
    const prior=await client.query(`SELECT p.proposer,d.reviewer,d.decision FROM grant_proposals p
      LEFT JOIN grant_decisions d ON d.organization_id=p.organization_id AND d.proposal_id=p.id
      WHERE p.organization_id=$1 AND p.id=$2`,params.slice(0,2));
    const row=prior.rows[0];
    if (!row) return reply("Proposal unavailable",404);
    if (row.proposer===operator.name) return reply("A different operator must review this proposal",403);
    if (row.reviewer===operator.name && row.decision===input.action) return reply({decision:row.decision});
    return reply("Decision already recorded or supporting evidence superseded",409);
  });
}
