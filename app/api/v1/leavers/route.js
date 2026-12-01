import { requireOperator } from "../../../../lib/auth.mjs";
import { visible, visibleSources } from "../../../../lib/teams.mjs";
import { leaverOverview } from "../../../../lib/leavers.mjs";

export const dynamic = "force-dynamic";

export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  // Team members see their own team's systems and laptops only.
  const mine = await visibleSources(operator);
  const people = (await leaverOverview(operator.organization_id))
    .map((p) => (mine === null ? p : { ...p, systems: p.systems.filter((s) => visible(mine, s.source)), laptops: p.laptops.filter((l) => visible(mine, l.device)) }))
    .filter((p) => p.systems.length || p.laptops.length);
  return Response.json(people, { headers: { "Cache-Control": "no-store" } });
}
