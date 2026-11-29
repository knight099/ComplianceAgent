import { authenticate } from "../../../../lib/auth.mjs";
import { isGrantExecutor } from "../../../../lib/grant-executor-identity.mjs";
import { scopedQuery } from "../../../../lib/store.mjs";

export const dynamic = "force-dynamic";
export async function POST(req) {
  const relay = await authenticate(req,"relay");
  if (!relay?.source || isGrantExecutor(relay)) return new Response(null,{status:403});
  const policy = new URL(req.url).searchParams.get("policy");
  if (!policy) return new Response(null,{status:400});

  // The committed execution receipt is the work item. Uploaded evidence is its acknowledgment.
  const {rows} = await scopedQuery("assessment",relay.organization_id,`
    WITH candidate AS (
      SELECT x.proposal_id,p.employee,p.account,p.resource
      FROM grant_executions x
      JOIN grant_proposals p ON p.organization_id=x.organization_id AND p.id=x.proposal_id
      JOIN access_reviews r ON r.organization_id=p.organization_id AND r.id=p.review_id
      LEFT JOIN grant_verification_results v ON v.organization_id=x.organization_id AND v.proposal_id=x.proposal_id
      WHERE x.organization_id=$1 AND x.source=$2 AND x.relay<>$3 AND r.report->'policy'->>'id'=$4
        AND x.state='awaiting_verification'
        AND (v.result IS NULL OR (v.result='inconclusive' AND v.observed_at<=statement_timestamp()-interval '15 minutes'))
        AND (x.verification_requested_at IS NULL OR x.verification_requested_at<=statement_timestamp()-interval '5 minutes')
      ORDER BY x.verification_requested_at NULLS FIRST,x.finished_at,x.proposal_id
      LIMIT 1 FOR UPDATE OF x SKIP LOCKED
    )
    UPDATE grant_executions x SET verification_requested_at=statement_timestamp()
    FROM candidate c WHERE x.organization_id=$1 AND x.proposal_id=c.proposal_id
    RETURNING x.proposal_id,x.source,x.finished_at,c.employee,c.account,c.resource`,
    [relay.organization_id,relay.source,relay.name,policy]);
  return Response.json(rows[0] ?? null,{headers:{"Cache-Control":"no-store"}});
}
