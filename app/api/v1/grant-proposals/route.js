import { requireOperator } from "../../../../lib/auth.mjs";
import { organizationTransaction, scopedQuery } from "../../../../lib/store.mjs";

export const dynamic = "force-dynamic";
const individual = () => ["named","oidc","saml"].includes(process.env.AUTH_MODE);
const reply = (body, status=200) => Response.json(body, {status,headers:{"Cache-Control":"no-store"}});
function mayDecide(operator) {
  if (individual() && operator.can_approve === true) return true;
  try {
    const configured = JSON.parse(process.env.REMEDIATION_APPROVERS || "{}")[operator.organization_id];
    return individual() && Array.isArray(configured) && configured.includes(operator.name);
  } catch { return false; }
}

export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const {rows} = await scopedQuery("assessment",operator.organization_id,`
    SELECT p.*, statement_timestamp() AS checked_at,r.source,r.report->'policy'->>'id' AS policy_id,r.report->'policy'->>'version' AS version,
      x.state AS execution_state,x.outcome,x.attempts,x.finished_at,verification.review_id AS verification_review,verification.result AS verification_result,
      coalesce(log.entries,'[]'::jsonb) AS verification_attempts,
      CASE WHEN x.state='awaiting_verification' AND (verification.result IS NULL OR verification.result='inconclusive')
        THEN x.finished_at + interval '15 minutes' END AS verification_due_at,
      CASE WHEN x.state='awaiting_verification' AND (verification.result IS NULL OR verification.result='inconclusive')
        THEN greatest(x.finished_at,x.verification_requested_at+interval '5 minutes',verification.observed_at+interval '15 minutes')
        END AS next_collection_at,
      EXISTS (SELECT FROM jsonb_array_elements(r.report->'rows') item WHERE item->>'employeeId'=p.employee AND item->'resource'=p.resource AND item->'evidence'->'grantTarget' ? 'tableOid') AS target_recorded,
      coalesce(d.decision,'pending') AS status,d.reviewer,d.decided_at,
      EXISTS (SELECT FROM actionable_grants g WHERE g.organization_id=p.organization_id
        AND g.review_id=p.review_id AND g.employee=p.employee AND g.resource=p.resource) AS current
    FROM grant_proposals p JOIN access_reviews r ON r.organization_id=p.organization_id AND r.id=p.review_id
    LEFT JOIN grant_decisions d ON d.organization_id=p.organization_id AND d.proposal_id=p.id
    LEFT JOIN grant_executions x ON x.organization_id=p.organization_id AND x.proposal_id=p.id
    LEFT JOIN grant_verification_results verification ON verification.organization_id=p.organization_id AND verification.proposal_id=p.id
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('requested_at',a.requested_at,'collector',a.collector,'reason',a.reason)
        ORDER BY a.requested_at DESC) AS entries
      FROM (SELECT requested_at,collector,reason FROM verification_attempts
        WHERE organization_id=p.organization_id AND proposal_id=p.id ORDER BY requested_at DESC LIMIT 20) a
    ) log ON true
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
