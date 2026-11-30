import { readJson } from "../../../../../lib/read-json.mjs";
import { enrollRelay } from "../../../../../lib/relay-keys.mjs";
import { log } from "../../../../../lib/log.mjs";

export const dynamic = "force-dynamic";

// POST {token, publicKey, hostname}: one-time enrollment of a relay's public key.
export async function POST(req) {
  const { value, error } = await readJson(req, 4096);
  if (error) return error;
  try {
    const result = await enrollRelay(value ?? {});
    log("info", "relay enrolled", { relay: result.relayName, source: result.source, keyId: result.keyId });
    return Response.json(result, { status: 201 });
  } catch (e) {
    if (e.status) return Response.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
