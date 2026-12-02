import { requireOperator } from "../../../../lib/auth.mjs";
export const dynamic = "force-dynamic";

export async function GET(req) {
  const headers = { "Cache-Control": "private, no-store" };
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  return Response.json({
    name: operator.name,
    role: operator.role ?? (operator.ai_enabled ? "analyst" : "reviewer"),
    organization: operator.organization_id,
    canApprove: operator.can_approve === true,
    mode: process.env.AUTH_MODE || "shared",
  }, { headers });
}
