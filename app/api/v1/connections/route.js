import { requireOperator } from "../../../../lib/auth.mjs";
import { readJson } from "../../../../lib/read-json.mjs";
import { isAdmin } from "../../../../lib/admin.mjs";
import { vaultConfigured, VaultError } from "../../../../lib/credential-vault.mjs";
import {
  ConnectionError, catalog, createConnection, listConnections, removeConnection, runConnection, setMapping, validateInput,
} from "../../../../lib/managed-connections.mjs";

export const dynamic = "force-dynamic";
const reply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function admin(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  if (!isAdmin(operator)) return reply({ error: "Connections need an individual account with the admin role" }, 403);
  return operator;
}

export async function GET(req) {
  const operator = await admin(req);
  if (operator instanceof Response) return operator;
  return reply({ vault: vaultConfigured(), catalog: catalog(), connections: await listConnections(operator.organization_id) });
}

// POST {op: create_token | run | remove | set_mapping, ...}
export async function POST(req) {
  const operator = await admin(req);
  if (operator instanceof Response) return operator;
  const { value, error } = await readJson(req);
  if (error) return error;
  try {
    if (value.op === "create_token") {
      const { settings, secrets } = validateInput(value.provider, value.fields, "token");
      return reply(await createConnection(operator, value.provider, "token", settings, secrets));
    }
    if (value.op === "run") return reply(await runConnection(operator.organization_id, value.id));
    if (value.op === "remove") {
      await removeConnection(operator, value.id);
      return reply({ ok: true });
    }
    if (value.op === "set_mapping") return reply(await setMapping(operator, value.id, value.mapping));
    return reply({ error: "Unknown operation" }, 400);
  } catch (e) {
    if (e instanceof ConnectionError) return reply({ error: e.message }, e.status);
    if (e instanceof VaultError) return reply({ error: e.message }, 409);
    throw e;
  }
}
