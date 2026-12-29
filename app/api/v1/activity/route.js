// Activity checks: confidential data leaving the company's control.
//   POST (relay token)        an activity report (complyos.activity/v1), for example bulk reads from a relay
//   POST service-logins (admin) {source, roles}  logins that belong to applications, not people
//   GET  (operator)           findings and the sources they come from
import { authenticate, requireOperator } from "../../../../lib/auth.mjs";
import { isGrantExecutor } from "../../../../lib/grant-executor-identity.mjs";
import { visible, visibleSources } from "../../../../lib/teams.mjs";
import { futureDated, futureResponse } from "../../../../lib/report-time.mjs";
import { scopedQuery } from "../../../../lib/store.mjs";
import { activityOverview, storeActivity, validateActivity } from "../../../../lib/activity.mjs";

export const dynamic = "force-dynamic";
const reply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req) {
  const relay = await authenticate(req, "relay");
  if (!relay || isGrantExecutor(relay)) return new Response(null, { status: 403 });
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.body || []) {
    bytes += chunk.length;
    if (bytes > 8 * 1024 * 1024) return new Response(null, { status: 413 });
    chunks.push(chunk);
  }
  let report;
  try {
    report = validateActivity(JSON.parse(Buffer.concat(chunks)));
  } catch (e) {
    return reply({ error: e.message.startsWith("Invalid") ? e.message : "Invalid JSON" }, 400);
  }
  if (relay.source !== null && report.source !== relay.source) return new Response(null, { status: 403 });
  const future = futureDated(report);
  if (future) return futureResponse(future);
  return reply(await storeActivity(relay.organization_id, relay.name, report), 201);
}

export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const mine = await visibleSources(operator);
  const overview = await activityOverview(operator.organization_id);
  const serviceLogins = (await scopedQuery("assessment", operator.organization_id,
    "SELECT substr(source, 16) AS source, mapping->'roles' AS roles FROM connection_mappings WHERE organization_id=$1 AND source LIKE 'service-logins:%'", [operator.organization_id])).rows;
  return reply({
    thresholds: overview.thresholds,
    sources: overview.sources.filter((s) => visible(mine, s.source)),
    findings: overview.findings.filter((f) => visible(mine, f.source)),
    serviceLogins: serviceLogins.filter((s) => visible(mine, s.source)),
  });
}
