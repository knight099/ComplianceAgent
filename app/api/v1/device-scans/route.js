import { requireOperator } from "../../../../lib/auth.mjs";
import { latestDeviceScans } from "../../../../lib/device-scans.mjs";

export const dynamic = "force-dynamic";

export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  return Response.json(await latestDeviceScans(operator.organization_id), {
    headers: { "Cache-Control": "no-store" },
  });
}
