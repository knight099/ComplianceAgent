import { requireOperator } from "../../../../lib/auth.mjs";
import { leaverOverview } from "../../../../lib/leavers.mjs";

export const dynamic = "force-dynamic";

export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  return Response.json(await leaverOverview(operator.organization_id), { headers: { "Cache-Control": "no-store" } });
}
