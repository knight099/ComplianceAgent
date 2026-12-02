import { visible, visibleSources } from "../../../../lib/teams.mjs";
import { futureDated, futureResponse } from "../../../../lib/report-time.mjs";
import { authenticate, requireOperator } from "../../../../lib/auth.mjs";
import { isGrantExecutor } from "../../../../lib/grant-executor-identity.mjs";
import { validateSharingReport } from "../../../../connectors/m365/index.mjs";
import { latestSharingReviews, storeSharingReview } from "../../../../lib/sharing-reviews.mjs";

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
    report = validateSharingReport(JSON.parse(Buffer.concat(chunks)));
  } catch (e) {
    return Response.json({ error: e.message.startsWith("Invalid") ? e.message : "Invalid JSON" }, { status: 400 });
  }
  if (relay.source !== null && report.source !== relay.source) return new Response(null, { status: 403 });
  const future = futureDated(report);
  if (future) return futureResponse(future);
  return Response.json(await storeSharingReview(relay, report));
}

export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const mine = await visibleSources(operator);
  return Response.json((await latestSharingReviews(operator.organization_id)).filter((r) => visible(mine, r.source)), { headers: { "Cache-Control": "no-store" } });
}
