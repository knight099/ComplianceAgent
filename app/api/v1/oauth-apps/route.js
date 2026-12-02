// Apps with OAuth access to the Microsoft tenant (shadow SaaS), uploaded by the Entra relay.
import { authenticate, requireOperator } from "../../../../lib/auth.mjs";
import { isGrantExecutor } from "../../../../lib/grant-executor-identity.mjs";
import { futureDated, futureResponse } from "../../../../lib/report-time.mjs";
import { saveEvidence } from "../../../../lib/store.mjs";
import { visible, visibleSources } from "../../../../lib/teams.mjs";
import { latestOAuthApps } from "../../../../lib/oauth-apps.mjs";
import { validateOAuthApps } from "../../../../connectors/entra/oauth-apps.mjs";

export const dynamic = "force-dynamic";

export async function POST(req) {
  const relay = await authenticate(req, "relay");
  if (!relay || isGrantExecutor(relay)) return new Response(null, { status: 403 });
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.body || []) {
    bytes += chunk.length;
    if (bytes > 16 * 1024 * 1024) return new Response(null, { status: 413 });
    chunks.push(chunk);
  }
  let report;
  try {
    report = validateOAuthApps(JSON.parse(Buffer.concat(chunks)));
  } catch (e) {
    return Response.json({ error: e.message.startsWith("Invalid") ? e.message : "Invalid JSON" }, { status: 400 });
  }
  if (relay.source !== null && report.source !== relay.source) return new Response(null, { status: 403 });
  const future = futureDated(report);
  if (future) return futureResponse(future);
  const id = await saveEvidence({
    source: report.source, collector: "entra-oauth-apps/1", mode: "Imported", status: report.coverage.complete ? "Observed" : "Unknown",
    observed: report.observedAt, facts: [report],
  }, relay.organization_id);
  return Response.json({ id, apps: report.apps.length, high: report.apps.filter((a) => a.risk === "high").length });
}

export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const mine = await visibleSources(operator);
  return Response.json((await latestOAuthApps(operator.organization_id)).filter((r) => visible(mine, r.source)), { headers: { "Cache-Control": "no-store" } });
}
