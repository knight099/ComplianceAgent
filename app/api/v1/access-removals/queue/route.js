import { authenticate } from "../../../../../lib/auth.mjs";
import { isGrantExecutor } from "../../../../../lib/grant-executor-identity.mjs";
import { readJson } from "../../../../../lib/read-json.mjs";
import { RemovalError, completeRemoval, leaseRemoval, renewLease } from "../../../../../lib/access-removals.mjs";

export const dynamic = "force-dynamic";
const reply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

// Only a source-bound executor listed in REMEDIATION_EXECUTORS may lease or report.
async function executor(req) {
  const relay = await authenticate(req, "relay");
  return relay && isGrantExecutor(relay) ? relay : null;
}

export async function GET(req) {
  const relay = await executor(req);
  if (!relay) return new Response(null, { status: 403 });
  const work = await leaseRemoval(relay);
  return work ? reply(work) : new Response(null, { status: 204 });
}

// POST {id, outcome: "executed"|"failed", detail}
export async function POST(req) {
  const relay = await executor(req);
  if (!relay) return new Response(null, { status: 403 });
  const { value, error } = await readJson(req, 16384);
  if (error) return error;
  if (typeof value?.id !== "string" || !/^[0-9a-f-]{36}$/i.test(value.id)) return reply({ error: "Invalid removal ID" }, 400);
  try {
    return reply(await completeRemoval(relay, value));
  } catch (e) {
    if (e instanceof RemovalError) return reply({ error: e.message }, e.status);
    throw e;
  }
}

// PATCH {id}: the executor holding the lease extends it while a long action runs.
export async function PATCH(req) {
  const relay = await executor(req);
  if (!relay) return new Response(null, { status: 403 });
  const { value, error } = await readJson(req, 1024);
  if (error) return error;
  if (typeof value?.id !== "string" || !/^[0-9a-f-]{36}$/i.test(value.id)) return reply({ error: "Invalid removal ID" }, 400);
  try {
    return reply(await renewLease(relay, value));
  } catch (e) {
    if (e instanceof RemovalError) return reply({ error: e.message }, e.status);
    throw e;
  }
}
