import { requireOperator } from "../../../../../lib/auth.mjs";
import { listAttempts } from "../../../../../lib/access-removals.mjs";

export const dynamic = "force-dynamic";

// GET ?id=<removal id>: the execution journal of one removal.
export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const id = new URL(req.url).searchParams.get("id");
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ error: "Invalid removal ID" }, { status: 400 });
  return Response.json(await listAttempts(operator.organization_id, id), { headers: { "Cache-Control": "no-store" } });
}
