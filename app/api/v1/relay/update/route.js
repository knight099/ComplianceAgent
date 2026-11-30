import { readFileSync, existsSync } from "node:fs";
import { authenticate } from "../../../../../lib/auth.mjs";

export const dynamic = "force-dynamic";

// The signed update manifest for Go relays. The relay verifies the vendor signature with a key
// built into the binary, so this server cannot push an unsigned or altered update.
export async function GET(req) {
  const relay = await authenticate(req, "relay");
  if (!relay) return new Response(null, { status: 403 });
  const file = process.env.RELAY_UPDATE_MANIFEST;
  if (!file || !existsSync(file)) return new Response(null, { status: 204 });
  return new Response(readFileSync(file), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
