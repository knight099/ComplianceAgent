import { mayRunAudits, requireOperator, roleRequired } from "../../../../lib/auth.mjs";
import { readJson } from "../../../../lib/read-json.mjs";
import { visible, visibleSources } from "../../../../lib/teams.mjs";
import { CanaryError, canaryResults, coverage, plantCanary, removeCanary } from "../../../../lib/coverage.mjs";

export const dynamic = "force-dynamic";
const reply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const mine = await visibleSources(operator);
  const [cov, canaries] = await Promise.all([coverage(operator.organization_id, new Date(), mine), canaryResults(operator.organization_id)]);
  return reply({ coverage: cov, canaries: canaries.filter((c) => visible(mine, c.source)) });
}

// POST {op:"plant", kind, source, location, category} | {op:"remove", id}
export async function POST(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const { value, error } = await readJson(req);
  if (error) return error;
  if (!mayRunAudits(operator)) return roleRequired("Managing canary tests");
  try {
    if (value?.op === "plant") {
      if (!visible(await visibleSources(operator), value.source)) return reply({ error: "That system belongs to another team" }, 403);
      return reply(await plantCanary(operator, value), 201);
    }
    if (value?.op === "remove") return reply(await removeCanary(operator, value.id, await visibleSources(operator)));
    return reply({ error: "Unknown operation" }, 400);
  } catch (e) {
    if (e instanceof CanaryError) return reply({ error: e.message }, e.status);
    throw e;
  }
}
