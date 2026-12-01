import { mayRunAudits, requireOperator, roleRequired } from "../../../../../lib/auth.mjs";
import { createAuditReport, reportRegister } from "../../../../../lib/audit-report.mjs";
import { log } from "../../../../../lib/log.mjs";

export const dynamic = "force-dynamic";

// POST: generate, sign and register a new audit report; returns the PDF.
export async function POST(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  if (!mayRunAudits(operator)) return roleRequired("Issuing an audit report");
  const report = await createAuditReport(operator.organization_id, operator.name);
  log("info", "audit report issued", { organization: operator.organization_id, report: report.id, by: operator.name });
  return new Response(report.pdf, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="complyos-audit-${report.id}.pdf"`,
      "Cache-Control": "no-store",
      "X-Report-Id": report.id,
      "X-Report-Sha256": report.sha256,
      "X-Report-Signature": report.signature,
      "X-Report-Key-Id": report.keyId,
    },
  });
}

// GET: the register of issued reports, or one report's signature (?id=...&format=signature).
export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const url = new URL(req.url);
  const rows = await reportRegister(operator.organization_id);
  const id = url.searchParams.get("id");
  if (id) {
    const row = rows.find((r) => r.id === id);
    if (!row) return Response.json({ error: "Report not found" }, { status: 404 });
    const body = { id: row.id, sha256: row.sha256, signature: row.signature, keyId: row.key_id, algorithm: "Ed25519", issuedAt: row.created_at, issuedBy: row.generated_by };
    return Response.json(body, {
      headers: url.searchParams.get("format") === "signature"
        ? { "Content-Disposition": `attachment; filename="complyos-audit-${row.id}.signature.json"`, "Cache-Control": "no-store" }
        : { "Cache-Control": "no-store" },
    });
  }
  return Response.json(rows, { headers: { "Cache-Control": "no-store" } });
}
