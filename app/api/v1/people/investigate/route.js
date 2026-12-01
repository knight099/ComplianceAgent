// Cross-system investigation of one person: POST {employee, provider?, model?, key?}.
import { requireOperator } from "../../../../../lib/auth.mjs";
import { readJson } from "../../../../../lib/read-json.mjs";
import { modelConnections } from "../../../../../lib/ai.mjs";
import { visibleSources } from "../../../../../lib/teams.mjs";
import { loadPersonCase } from "../../../../../lib/person-case.mjs";
import { investigatePerson } from "../../../../../lib/agent/person-investigator.mjs";
import { recordAiActivity } from "../../../../../lib/ai-activity.mjs";

export const dynamic = "force-dynamic";
const reply = (data, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req) {
  const { value, error } = await readJson(req, 16384);
  if (error) return error;
  const { employee, provider, model, key } = value ?? {};
  if (typeof employee !== "string" || !employee.trim() || employee.length > 200) return reply({ error: "Choose a person" }, 400);
  const useModel = provider !== undefined;
  const operator = await requireOperator(req, { ai: useModel });
  if (operator instanceof Response) return operator;
  let connection;
  if (useModel) {
    let available;
    try {
      available = modelConnections(operator.organization_id)[provider];
    } catch {
      return reply({ error: "Model configuration unavailable." }, 503);
    }
    if (!available?.models.includes(model) || (key !== undefined && (typeof key !== "string" || key.length > 8192)))
      return reply({ error: "Model not approved for this organization" }, 400);
    connection = { endpoint: available.endpoint, model, key };
  }
  const caseData = await loadPersonCase(operator.organization_id, employee, await visibleSources(operator));
  if (!caseData) return reply({ error: "No evidence for this person" }, 404);
  const started = Date.now();
  const result = await investigatePerson(caseData, connection);
  await recordAiActivity(operator.organization_id, {
    actor: operator.name, operation: "investigate_person", provider: connection ? provider : null, model: connection ? model : null,
    mode: result.mode, outcome: result.fallback ? "fallback: " + result.fallback : "ok", modelCalls: result.modelCalls ?? 0,
    masked: result.masked ?? 0, latencyMs: Date.now() - started, requestId: req.headers.get("x-request-id"),
  });
  return reply({ ...result, note: "Recommendations are proposals. Removals still need a second person's approval." });
}
