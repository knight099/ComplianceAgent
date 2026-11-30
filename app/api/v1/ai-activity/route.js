import { requireOperator } from "../../../../lib/auth.mjs";
import { recentAiActivity } from "../../../../lib/ai-activity.mjs";

export const dynamic = "force-dynamic";

// The organization's AI audit trail: who used which model for what, and the outcome.
export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const limit = Number(new URL(req.url).searchParams.get("limit") ?? 100);
  return Response.json(await recentAiActivity(operator.organization_id, Number.isFinite(limit) ? limit : 100), {
    headers: { "Cache-Control": "no-store" },
  });
}
