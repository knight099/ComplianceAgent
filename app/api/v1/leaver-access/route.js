import { createHash } from "node:crypto";
import { authenticate, requireOperator } from "../../../../lib/auth.mjs";
import { isGrantExecutor } from "../../../../lib/grant-executor-identity.mjs";
import { scopedQuery } from "../../../../lib/store.mjs";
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
  const payload = JSON.stringify(report);
  const id = createHash("sha256").update(payload).digest("hex");
  await scopedQuery(
    "assessment",
    relay.organization_id,
    `INSERT INTO leaver_access_reports(organization_id,id,system,source,observed_at,submitted_by,report)
     VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
    [relay.organization_id, id, report.system, report.source, report.observedAt, relay.name, payload],
  );
  return Response.json({ id });
}

// Latest report per system and source.
export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  return Response.json(await latestLeaverReports(operator.organization_id), {
    headers: { "Cache-Control": "no-store" },
  });
}
