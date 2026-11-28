import { requireOperator } from "../../../../lib/auth.mjs";
import { scopedQuery, organizationTransaction } from "../../../../lib/store.mjs";

export const dynamic = "force-dynamic";

// Reconstruct episodes from immutable receipts in collection order. A late upload
// and a retry therefore have the same effect as collecting the evidence in order.
const episodes = `
WITH observations AS (
  SELECT r.source, r.report->'policy'->>'id' AS policy_id, row->>'employeeId' AS employee,
    row->>'databaseRole' AS account, row->'resource' AS resource, r.observed_at, r.id,
    row->>'outcome' = 'EXCESS_ACCESS' AS excess,
    row->>'outcome' = 'AS_EXPECTED' AND row->>'observed' = 'none'
      AND pg->>'coverage' = 'observed' AND pg->>'observedAt' = r.report->>'observedAt' AS verified
  FROM access_reviews r
  CROSS JOIN LATERAL jsonb_array_elements(r.report->'rows') AS items(row)
  CROSS JOIN LATERAL jsonb_array_elements(row->'evidence'->'observations') AS facts(pg)
  WHERE r.organization_id=$1 AND r.observed_at <= statement_timestamp()
    AND pg->>'kind' = 'postgres.catalog-select'
), instants AS (
  SELECT source, policy_id, employee, account, resource, observed_at,
    min(id) FILTER (WHERE excess) AS finding, count(*) FILTER (WHERE excess) AS findings,
    CASE WHEN bool_and(coalesce(verified,false)) THEN min(id) END AS verification
  FROM observations GROUP BY source, policy_id, employee, account, resource, observed_at
), boundaries AS (
  SELECT *, count(verification) OVER (
    PARTITION BY source, policy_id, employee, account, resource ORDER BY observed_at
    ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
  ) AS episode
  FROM instants
), summaries AS (
SELECT source, policy_id, employee, account, resource, episode,
  min(observed_at) FILTER (WHERE finding IS NOT NULL) AS opened_at,
  (array_agg(finding ORDER BY observed_at) FILTER (WHERE finding IS NOT NULL))[1] AS opening_review,
  max(observed_at) FILTER (WHERE finding IS NOT NULL) AS last_excess_at,
  sum(findings)::integer AS findings, max(verification) AS verification_review,
  max(observed_at) FILTER (WHERE verification IS NOT NULL) AS verified_at
FROM boundaries GROUP BY source, policy_id, employee, account, resource, episode
HAVING sum(findings)>0
), activity AS (
  SELECT b.source,b.policy_id,b.employee,b.account,b.resource,b.episode,
    jsonb_agg(jsonb_build_object('id',a.event_id,'type',a.kind,'actor',a.actor,'note',a.note,
      'recorded_at',a.recorded_at) ORDER BY a.recorded_at,a.event_id) AS history,
    (array_agg(a.actor ORDER BY a.recorded_at DESC,a.event_id DESC)
      FILTER (WHERE a.kind='take_ownership'))[1] AS owner
  FROM incident_activity a
  JOIN observations o ON o.id=a.review_id AND o.employee=a.employee AND o.resource=a.resource AND o.excess
  JOIN boundaries b USING (source,policy_id,account,observed_at)
  WHERE a.organization_id=$1 AND b.employee=o.employee AND b.resource=o.resource
  GROUP BY b.source,b.policy_id,b.employee,b.account,b.resource,b.episode
)
SELECT s.*, a.owner, coalesce(a.history,'[]'::jsonb) AS activity
FROM summaries s LEFT JOIN activity a USING (source,policy_id,employee,account,resource,episode)
ORDER BY s.verified_at IS NOT NULL,s.last_excess_at DESC,s.source,s.policy_id,s.employee,s.account,s.resource
`;

export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const { rows } = await scopedQuery("assessment", operator.organization_id, episodes, [operator.organization_id]);
  const canRecord = ["oidc","named"].includes(process.env.AUTH_MODE);
  return Response.json(rows.map(row => ({...row, can_record: canRecord})), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  if (!["oidc","named"].includes(process.env.AUTH_MODE))
    return new Response("Sign in with an individual operator account", {status:403});
  if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
    return new Response(null,{status:415});
  let event;
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of req.body || []) {
      bytes += chunk.length;
      if (bytes > 32768) return new Response(null,{status:413});
      chunks.push(chunk);
    }
    event = JSON.parse(Buffer.concat(chunks));
  } catch { return new Response(null,{status:400}); }
  const {id,review,employee,resource,type,note} = event ?? {};
  if (typeof id !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ||
      typeof review !== "string" || !/^[a-f0-9]{64}$/.test(review) ||
      typeof employee !== "string" || !employee.trim() || !Array.isArray(resource) || resource.length !== 2 ||
      !resource.every(part => typeof part === "string" && part.trim()) ||
      !["take_ownership","investigation","manual_remediation"].includes(type) ||
      typeof note !== "string" || note.length > 2000 || (!note.trim() && type !== "take_ownership") ||
      [employee,note,...resource].some(value => value.includes("\0")))
    return new Response("Invalid activity", {status:400});
  const params = [operator.organization_id,id,review,employee,JSON.stringify(resource),type,note.trim(),operator.name];
  const status = await organizationTransaction("assessment",operator.organization_id,async client => {
    const finding = await client.query(`SELECT 1 FROM access_reviews r,
      LATERAL jsonb_array_elements(report->'rows') AS items(row)
      WHERE organization_id=$1 AND id=$2 AND observed_at<=statement_timestamp()
      AND row->>'employeeId'=$3 AND row->'resource'=$4::jsonb AND row->>'outcome'='EXCESS_ACCESS'`,
      [params[0],review,employee,params[4]]);
    if (!finding.rowCount) return 404;
    const inserted = await client.query(`INSERT INTO incident_activity
      (organization_id,event_id,review_id,employee,resource,kind,note,actor)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,params);
    if (inserted.rowCount) return 201;
    const duplicate = await client.query(`SELECT 1 FROM incident_activity WHERE organization_id=$1 AND event_id=$2
      AND review_id=$3 AND employee=$4 AND resource=$5 AND kind=$6 AND note=$7 AND actor=$8`,params);
    return duplicate.rowCount ? 200 : 409;
  });
  return new Response(null,{status});
}
