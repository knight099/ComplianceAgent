import { requireOperator } from "../../../../../lib/auth.mjs";
import { reportRegister } from "../../../../../lib/audit-report.mjs";
import { publicKeys, sha256, verifyReport } from "../../../../../lib/report-signing.mjs";

export const dynamic = "force-dynamic";

// POST the PDF bytes; answers whether it is an unmodified report issued by this installation.
export async function POST(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const chunks = [];
  let size = 0;
  for await (const chunk of req.body || []) {
    size += chunk.length;
    if (size > 50 * 1024 * 1024) return Response.json({ error: "File too large" }, { status: 413 });
    chunks.push(chunk);
  }
  const pdf = Buffer.concat(chunks);
  const hash = sha256(pdf);
  const row = (await reportRegister(operator.organization_id)).find((r) => r.sha256 === hash);
  if (!row) return Response.json({ valid: false, sha256: hash, reason: "No report with this content was issued. The file may have been changed." });
  // Verified with the key that signed it, so reports stay valid after a key rotation.
  const pem = publicKeys()[row.key_id];
  const valid = !!pem && verifyReport(pdf, row.signature, pem);
  return Response.json({ valid, sha256: hash, id: row.id, issuedAt: row.created_at, issuedBy: row.generated_by, ...(valid ? {} : { reason: "Signature does not match" }) });
}
