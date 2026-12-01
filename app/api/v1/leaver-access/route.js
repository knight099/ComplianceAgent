import { createHash } from "node:crypto";
import { visible, visibleSources } from "../../../../lib/teams.mjs";
import { futureDated, futureResponse } from "../../../../lib/report-time.mjs";
import { authenticate, requireOperator } from "../../../../lib/auth.mjs";
import { isGrantExecutor } from "../../../../lib/grant-executor-identity.mjs";
import { organizationTransaction } from "../../../../lib/store.mjs";
import { verifyRemovals } from "../../../../lib/access-removals.mjs";
import { validateLeaverReport } from "../../../../lib/leaver-access-contract.mjs";
import { latestLeaverReports } from "../../../../lib/leaver-access.mjs";

export const dynamic = "force-dynamic";

// Relay upload of a GitHub or AWS leaver access report.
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
    report = validateLeaverReport(JSON.parse(Buffer.concat(chunks)));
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
      `INSERT INTO leaver_access_reports(organization_id,id,system,source,observed_at,submitted_by,report)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
      [relay.organization_id, id, report.system, report.source, report.observedAt, relay.name, payload],
    );
    // A new, independent report decides any executed removals for this source.
    // Only a relay bound to this source can decide removals (the shared installation token cannot).
    return inserted.rowCount && relay.source !== null ? verifyRemovals(relay.organization_id, id, report, db) : { verified: 0, reopened: 0 };
  });
  return Response.json({ id, ...verification });
}

// Latest report per system and source.
export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const mine = await visibleSources(operator);
  return Response.json((await latestLeaverReports(operator.organization_id)).filter((r) => visible(mine, r.source)), {
    headers: { "Cache-Control": "no-store" },
  });
}
