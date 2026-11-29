import { authenticate } from "../../../../lib/auth.mjs";
import { isGrantExecutor } from "../../../../lib/grant-executor-identity.mjs";
import { scopedQuery } from "../../../../lib/store.mjs";

export const dynamic = "force-dynamic";
const reply = (body,status=200) => Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export async function POST(req) {
  const relay=await authenticate(req,"relay");
  if (!isGrantExecutor(relay)) return reply("Executor permission required",403);
  const params=[relay.organization_id,relay.source,relay.name];
  const query=(sql,args=params)=>scopedQuery("assessment",relay.organization_id,sql,args);
  const url=new URL(req.url);
  const action=url.searchParams.get("action");
  if (action==="claim") {
    const result=await query(`WITH candidate AS (
      SELECT proposal_id FROM grant_executions WHERE organization_id=$1 AND source=$2
      AND (state='queued' OR (state='leased' AND lease_until<=statement_timestamp()))
      ORDER BY queued_at,proposal_id LIMIT 1 FOR UPDATE SKIP LOCKED
    ), claimed AS (
      UPDATE grant_executions x SET state='leased',lease=gen_random_uuid(),lease_until=statement_timestamp()+interval '2 minutes',
        relay=$3,attempts=attempts+1 FROM candidate c
      WHERE x.organization_id=$1 AND x.proposal_id=c.proposal_id RETURNING x.*
    ) SELECT x.proposal_id,x.lease,x.source,x.organization_id,x.target,p.account,p.resource,x.attempts
      FROM claimed x JOIN grant_proposals p ON p.organization_id=x.organization_id AND p.id=x.proposal_id`);
    return reply(result.rows[0] ?? null);
  }
  const lease=url.searchParams.get("lease");
  if (!uuid.test(lease || "")) return reply("Invalid lease",400);
  if (action==="preflight") {
    const result=await query(`SELECT 1 FROM grant_executions x JOIN grant_proposals p
      ON p.organization_id=x.organization_id AND p.id=x.proposal_id
      JOIN actionable_grants g ON g.organization_id=p.organization_id AND g.review_id=p.review_id
        AND g.employee=p.employee AND g.resource=p.resource AND g.account=p.account
      WHERE x.organization_id=$1 AND x.source=$2 AND x.relay=$3 AND x.lease=$4
        AND x.state='leased' AND x.attempts=1 AND x.lease_until>statement_timestamp()`,[...params,lease]);
    return reply({authorized:result.rowCount===1});
  }
  const outcome=url.searchParams.get("outcome");
  if (action!=="finish" || !["revoked","already_absent","precondition_failed","uncertain"].includes(outcome))
    return reply("Invalid execution receipt",400);
  const result=await query(`UPDATE grant_executions SET
    state=CASE WHEN $5 IN ('revoked','already_absent') THEN 'awaiting_verification' ELSE 'needs_review' END,
    outcome=$5,finished_at=coalesce(finished_at,statement_timestamp())
    WHERE organization_id=$1 AND source=$2 AND relay=$3 AND lease=$4
      AND ((state='leased' AND lease_until>statement_timestamp()) OR outcome=$5) RETURNING state`,[...params,lease,outcome]);
  return result.rowCount ? reply(result.rows[0]) : reply("Lease superseded",409);
}
