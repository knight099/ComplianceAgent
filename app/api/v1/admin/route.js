import { requireOperator } from "../../../../lib/auth.mjs";
import { readJson } from "../../../../lib/read-json.mjs";
import {
  AdminError, adminEvents, connectSystem, connectionStatus, connections, enrollLaptop, inviteOperator, isAdmin,
  listIdentities, revokeIdentity, updateOperator,
} from "../../../../lib/admin.mjs";

export const dynamic = "force-dynamic";
const reply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function admin(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  if (!isAdmin(operator))
    return reply({ error: "Administration needs an individual account with the admin role", mode: process.env.AUTH_MODE || "shared" }, 403);
  return operator;
}

export async function GET(req) {
  const operator = await admin(req);
  if (operator instanceof Response) return operator;
  const [identities, status, events] = await Promise.all([
    listIdentities(operator.organization_id), connectionStatus(operator.organization_id), adminEvents(operator.organization_id),
  ]);
  return reply({
    organization: operator.organization_id, you: operator.name, mode: process.env.AUTH_MODE,
    operatorsManagedBy: process.env.AUTH_MODE === "oidc" ? "identity provider" : "complyos",
    identities, connections: status, events,
    catalog: Object.fromEntries(Object.entries(connections).map(([k, c]) => [k, { label: c.label, ask: c.ask }])),
    laptopEnrollment: Boolean(process.env.DEVICE_KEYS_FILE),
  });
}

// POST {op: invite | update | revoke | connect | enroll, ...}
export async function POST(req) {
  const operator = await admin(req);
  if (operator instanceof Response) return operator;
  const { value, error } = await readJson(req);
  if (error) return error;
  try {
    switch (value?.op) {
      case "invite": return reply(await inviteOperator(operator, value), 201);
      case "update": return reply(await updateOperator(operator, value));
      case "revoke": return reply(await revokeIdentity(operator, value));
      case "connect": return reply(await connectSystem(operator, value), 201);
      case "enroll": return reply(await enrollLaptop(operator, value), 201);
      default: return reply({ error: "Unknown operation" }, 400);
    }
  } catch (e) {
    if (e instanceof AdminError) return reply({ error: e.message }, e.status);
    throw e;
  }
}
