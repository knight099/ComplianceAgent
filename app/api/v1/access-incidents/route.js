import { requireOperator } from "../../../../lib/auth.mjs";
import { scopedQuery, organizationTransaction } from "../../../../lib/store.mjs";
import { episodes } from "../../../../lib/incidents.mjs";

export const dynamic = "force-dynamic";

export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const { rows } = await scopedQuery("assessment", operator.organization_id, episodes, [operator.organization_id]);
  const canRecord = ["oidc","named","saml"].includes(process.env.AUTH_MODE);
  return Response.json(rows.map(row => ({...row, can_record: canRecord})), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  if (!["oidc","named","saml"].includes(process.env.AUTH_MODE))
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
