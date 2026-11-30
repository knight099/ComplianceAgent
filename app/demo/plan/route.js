import { requireOperator } from "../../../lib/auth.mjs";
import { modelConnections } from "../../../lib/ai.mjs";
import { controls } from "../../../lib/demo-audit.mjs";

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
    const response = await fetch(connection.endpoint, {method:"POST", redirect:"error", signal:AbortSignal.timeout(12000),
      headers:{"Content-Type":"application/json", ...(process.env.DEMO_AI_KEY ? {Authorization:"Bearer " + process.env.DEMO_AI_KEY} : {})},
      body:JSON.stringify({model, messages:[
        {role:"system",content:"Plan the sequence of a read-only compliance audit. Prioritize exposure of personal data, then identity and device controls. Return only a JSON array containing each supplied check ID exactly once in your recommended order."},
        {role:"user",content:JSON.stringify(ids)}
      ]})});
    if (!response.ok) throw Error();
    const order = JSON.parse((await response.json()).choices[0].message.content);
    if (!Array.isArray(order) || order.length !== ids.length || new Set(order).size !== ids.length || !order.every(id => ids.includes(id))) throw Error();
    return Response.json(order);
  } catch { return new Response("Model unavailable or plan invalid", {status:503}); }
}
