// A laptop enrolls itself with the deployment token baked into its installer: POST {token, hostname}.
import { readJson } from "../../../../lib/read-json.mjs";
import { FleetError, enrollFromFleet } from "../../../../lib/fleet.mjs";
import { log } from "../../../../lib/log.mjs";

export const dynamic = "force-dynamic";

export async function POST(req) {
  const { value, error } = await readJson(req, 4096);
  if (error) return error;
  const server = (process.env.PUBLIC_URL || new URL(req.url).origin).replace(/\/$/, "");
  try {
    const enrollment = await enrollFromFleet(value ?? {}, server);
    log("info", "laptop enrolled", { device: enrollment.device });
    return Response.json(enrollment, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof FleetError) return Response.json({ error: e.message }, { status: e.status, headers: { "Cache-Control": "no-store" } });
    throw e;
  }
}
