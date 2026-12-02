import { requireOperator } from "../../../../lib/auth.mjs";
import { visible, visibleSources } from "../../../../lib/teams.mjs";
import { latestDeviceScans } from "../../../../lib/device-scans.mjs";

export const dynamic = "force-dynamic";

export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const mine = await visibleSources(operator);
  return Response.json((await latestDeviceScans(operator.organization_id)).filter((s) => visible(mine, s.device)), {
    headers: { "Cache-Control": "no-store" },
  });
}
