import { requireOperator } from "../../../lib/auth.mjs";
import { modelConnections } from "../../../lib/ai.mjs";
import { controls } from "../../../lib/demo-audit.mjs";
import { callModel } from "../../../lib/agent/model-client.mjs";
import { extractJson } from "../../../lib/agent/structured.mjs";

export async function POST(req) {
  if (process.env.COMPLYOS_LOCAL_DEMO !== "1") return new Response(null, {status:404});
  const operator = await requireOperator(req, {ai:true});
  if (operator instanceof Response) return operator;
  if (req.headers.get("origin") !== new URL(req.url).origin && req.headers.get("origin") !== process.env.CONTROL_URL)
    return new Response(null, {status:403});
  const ids = await req.json().catch(() => null);
  if (!Array.isArray(ids) || !ids.length || ids.length > 3 || new Set(ids).size !== ids.length ||
      !ids.every(id => typeof id === "string" && Object.hasOwn(controls,id))) return new Response(null,{status:400});
  try {
    const provider = process.env.DEMO_AI_PROVIDER;
    const model = process.env.DEMO_AI_MODEL;
    const connection = modelConnections(operator.organization_id)[provider];
    if (!connection?.models.includes(model)) throw Error();
    const reply = await callModel({ endpoint: connection.endpoint, model, key: process.env.DEMO_AI_KEY }, { messages: [
      {role:"system",content:"Plan the sequence of a read-only compliance audit. Prioritize exposure of personal data, then identity and device controls. Return only a JSON array containing each supplied check ID exactly once in your recommended order."},
      {role:"user",content:JSON.stringify(ids)},
    ], maxTokens: 200 }, { timeoutMs: 12000, retries: 1 });
    const order = extractJson(reply.text);
    if (!Array.isArray(order) || order.length !== ids.length || new Set(order).size !== ids.length || !order.every(id => ids.includes(id))) throw Error();
    return Response.json(order);
  } catch { return new Response("Model unavailable or plan invalid", {status:503}); }
}
