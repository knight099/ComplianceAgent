import { createHash } from "node:crypto";
import { visible, visibleSources } from "../../../../lib/teams.mjs";
import { futureDated, futureResponse } from "../../../../lib/report-time.mjs";
import { authenticate, requireOperator } from "../../../../lib/auth.mjs";
import { isGrantExecutor } from "../../../../lib/grant-executor-identity.mjs";
import { organizationTransaction } from "../../../../lib/store.mjs";
import { validateSharingReport } from "../../../../connectors/m365/index.mjs";
import { verifySharingFixes } from "../../../../lib/access-removals.mjs";
import { latestSharingReviews } from "../../../../lib/sharing-reviews.mjs";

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
  const payload = JSON.stringify(report);
  const id = createHash("sha256").update(payload).digest("hex");
  const verification = await organizationTransaction("assessment", relay.organization_id, async (db) => {
    const inserted = await db.query(
      `INSERT INTO sharing_reviews(organization_id,id,source,observed_at,submitted_by,report)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [relay.organization_id, id, report.source, report.observedAt, relay.name, payload],
    );
    // Only a relay bound to this source can decide fixes (the shared installation token cannot).
    return inserted.rowCount && relay.source !== null ? verifySharingFixes(relay.organization_id, id, report, db) : { verified: 0, reopened: 0 };
  });
  return Response.json({ id, ...verification });
}

export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const mine = await visibleSources(operator);
  return Response.json((await latestSharingReviews(operator.organization_id)).filter((r) => visible(mine, r.source)), { headers: { "Cache-Control": "no-store" } });
}
