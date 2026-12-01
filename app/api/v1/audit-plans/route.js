import { requireOperator } from "../../../../lib/auth.mjs";
import { modelConnections } from "../../../../lib/ai.mjs";
import { planAudit, validateDocuments } from "../../../../lib/policy-planner.mjs";
import { recordAiActivity } from "../../../../lib/ai-activity.mjs";

export const dynamic = "force-dynamic";
const reply = (data, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

// POST {docs:[{name,text}], provider?, model?, key?}
// Without a provider the keyword rules build the plan. With one, the organization's
// approved model proposes it and the rules are the fallback.
export async function POST(req) {
  // Who is calling is checked before the body is read.
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  if (req.headers.get("content-type") !== "application/json")
    return reply({ error: "JSON required" }, 415);
  const chunks = [];
  let size = 0;
  for await (const part of req.body || []) {
    size += part.length;
    if (size > 262144) return reply({ error: "Request too large" }, 413);
    chunks.push(part);
  }
  let input;
  try {
    input = JSON.parse(Buffer.concat(chunks));
    validateDocuments(input?.docs);
  } catch (error) {
    return reply({ error: error.message.startsWith("Supply") ? error.message : "Invalid JSON" }, 400);
  }
  const useModel = input.provider !== undefined;
  if (useModel && !operator.ai_enabled)
    return reply({ error: "Model access requires the analyst role." }, 403);
  let model;
  if (useModel) {
    const connection = modelConnections(operator.organization_id)[input.provider];
    if (
      !connection ||
      !connection.models.includes(input.model) ||
      (input.key !== undefined && (typeof input.key !== "string" || input.key.length > 8192))
    )
      return reply({ error: "Model not approved for this organization" }, 400);
    model = { endpoint: connection.endpoint, model: input.model, key: input.key };
  }
  const docs = input.docs.map(({ name, text }) => ({ name, text }));
  const plan = await planAudit(docs, model);
  await recordAiActivity(operator.organization_id, {
    actor: operator.name,
    operation: "plan",
    provider: model ? input.provider : null,
    model: model ? input.model : null,
    mode: plan.mode,
    outcome: plan.fallback ? "fallback: " + plan.fallback : "ok · " + plan.checks.length + " checks",
    modelCalls: plan.modelCalls ?? 0,
    attempts: plan.attempts ?? 0,
    latencyMs: plan.latencyMs ?? 0,
    masked: plan.masked ?? 0,
    requestId: req.headers.get("x-request-id"),
  });
  return reply(plan);
}
