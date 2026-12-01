import { existsSync, readFileSync } from "node:fs";
import { database } from "../../../lib/store.mjs";
import { verifyDeviceUpload } from "../../../lib/evidence.mjs";
import { saveEvidence } from "../../../lib/store.mjs";
export async function POST(req) {
  try {
    const reader = req.body.getReader();
    let length = 0;
    const chunks = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 1048576) {
        await reader.cancel();
        return new Response(null, { status: 413 });
      }
      chunks.push(value);
    }
    const b = JSON.parse(Buffer.concat(chunks));
    const device = String(b?.device ?? "");
    // Keys are in the database; several organizations may use the same laptop name, so each
    // active key for that name is tried. An older installation's key file is used only for a
    // device the database has never seen, so a revoked laptop stays refused.
    let rows = [], known = true;
    try {
      ({ rows } = await database().query("SELECT * FROM public.device_key($1)", [device]));
      if (!rows.length) known = (await database().query("SELECT public.device_known($1) AS k", [device])).rows[0].k;
    } catch {
      known = false; // database not yet upgraded: use the key file below
    }
    const candidates = rows.map((r) => ({ key: r.key, organization: r.organization_id }));
    if (!candidates.length && !known && process.env.DEVICE_KEYS_FILE && existsSync(process.env.DEVICE_KEYS_FILE)) {
      const file = JSON.parse(readFileSync(process.env.DEVICE_KEYS_FILE, "utf8"));
      if (Object.hasOwn(file, device)) candidates.push(file[device]);
    }
    for (const entry of candidates) {
      let verified;
      try {
        verified = verifyDeviceUpload(b, { [device]: entry });
      } catch {
        continue;
      }
      return Response.json({ id: await saveEvidence(verified.observation, verified.organization) });
    }
    return new Response("Invalid enrollment or bundle", { status: 400 });
  } catch {
    return new Response("Invalid enrollment or bundle", { status: 400 });
  }
}
