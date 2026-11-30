import { requireOperator } from "../../../../../lib/auth.mjs";
import { modelConnections } from "../../../../../lib/ai.mjs";
import { loadIncidentCase } from "../../../../../lib/incidents.mjs";
import { investigate } from "../../../../../lib/agent/investigator.mjs";
import { recordAiActivity } from "../../../../../lib/ai-activity.mjs";

export const dynamic = "force-dynamic";
const reply = (data, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

// POST {review, employee, resource, provider?, model?, key?}
export async function POST(req) {
  if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
    return reply({ error: "JSON required" }, 415);
  let input;
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of req.body || []) {
      bytes += chunk.length;
      if (bytes > 16384) return reply({ error: "Request too large" }, 413);
      chunks.push(chunk);
    }
    input = JSON.parse(Buffer.concat(chunks));
  } catch {
    return reply({ error: "Invalid JSON" }, 400);
  }
  const { review, employee, resource, provider, model, key } = input ?? {};
  if (
    typeof review !== "string" || !/^[a-f0-9]{64}$/.test(review) ||
    typeof employee !== "string" || !employee.trim() || employee.length > 200 ||
    !Array.isArray(resource) || resource.length !== 2 ||
    !resource.every((part) => typeof part === "string" && part.trim() && part.length <= 200)
  )
    return reply({ error: "Invalid incident reference" }, 400);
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
  const caseData = await loadIncidentCase(operator.organization_id, { review, employee, resource });
  if (!caseData) return reply({ error: "Incident not found" }, 404);
  const started = Date.now();
  const result = await investigate(caseData, connection);
  await recordAiActivity(operator.organization_id, {
    actor: operator.name,
    operation: "investigate",
    provider: connection ? provider : null,
    model: connection ? model : null,
    mode: result.mode,
    outcome: result.fallback ? "fallback: " + result.fallback : "ok",
    modelCalls: result.modelCalls ?? 0,
    masked: result.masked ?? 0,
    latencyMs: Date.now() - started,
    requestId: req.headers.get("x-request-id"),
  });
  return reply({ ...result, note: "Recommendations are proposals. Changes still need the normal approval." });
}
