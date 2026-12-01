import { mayRunAudits, requireOperator, roleRequired } from "../../../../lib/auth.mjs";
import { readJson } from "../../../../lib/read-json.mjs";
import { BreachError, impactEstimate, listBreaches, recordBreach, updateBreach } from "../../../../lib/breaches.mjs";

export const dynamic = "force-dynamic";
const reply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

// GET → breaches with their 72-hour clock and an impact estimate per breach.
// GET ?impact=source1,source2 → impact estimate for those systems (before recording a breach).
export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  if (!mayRunAudits(operator)) return roleRequired("The breach register");
  const org = operator.organization_id;
  const impact = new URL(req.url).searchParams.get("impact");
  if (impact !== null) return reply(await impactEstimate(org, impact ? impact.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 100) : null));
  const breaches = await listBreaches(org);
  return reply(await Promise.all(breaches.map(async (b) => ({ ...b, impact: b.systems.length ? await impactEstimate(org, b.systems) : null }))));
}

// POST {op:"record", title, description, systems, discoveredAt} | {op:"board_notified"|"principals_notified"|"close", id, at}
export async function POST(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const { value, error } = await readJson(req);
  if (error) return error;
  if (!mayRunAudits(operator)) return roleRequired("Recording a breach");
  try {
    if (value?.op === "record") return reply(await recordBreach(operator, value), 201);
    return reply(await updateBreach(operator, value ?? {}));
  } catch (e) {
    if (e instanceof BreachError) return reply({ error: e.message }, e.status);
    throw e;
  }
}
