// Laptop deployment for administrators.
//   GET                                   deployments, enrolled laptop counts
//   POST {op:"create", label, days, maxDevices, folders, platform}   -> the installer (once, with its token)
//   POST {op:"revoke", id}
import { requireOperator } from "../../../../lib/auth.mjs";
import { readJson } from "../../../../lib/read-json.mjs";
import { isAdmin } from "../../../../lib/admin.mjs";
import { FleetError, createFleetToken, listFleetTokens, macInstaller, revokeFleetToken, windowsInstaller } from "../../../../lib/fleet.mjs";

export const dynamic = "force-dynamic";
const reply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function admin(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  if (!isAdmin(operator)) return reply({ error: "Laptop deployment needs an individual account with the admin role" }, 403);
  return operator;
}

export async function GET(req) {
  const operator = await admin(req);
  if (operator instanceof Response) return operator;
  return reply({ deployments: await listFleetTokens(operator.organization_id) });
}

export async function POST(req) {
  const operator = await admin(req);
  if (operator instanceof Response) return operator;
  const { value, error } = await readJson(req);
  if (error) return error;
  try {
    if (value?.op === "create") {
      if (!["windows", "macos", "both"].includes(value.platform)) throw new FleetError("Choose Windows, macOS or both");
      const server = (process.env.PUBLIC_URL || new URL(req.url).origin).replace(/\/$/, "");
      const t = await createFleetToken(operator, value);
      const files = [];
      if (value.platform !== "macos") files.push({ name: "complyos-windows.ps1", content: windowsInstaller(server, t.token) });
      if (value.platform !== "windows") files.push({ name: "complyos-macos.sh", content: macInstaller(server, t.token) });
      return reply({ id: t.id, label: t.label, expiresAt: t.expiresAt, files }, 201);
    }
    if (value?.op === "revoke") return reply(await revokeFleetToken(operator, value.id));
    return reply({ error: "Unknown operation" }, 400);
  } catch (e) {
    if (e instanceof FleetError) return reply({ error: e.message }, e.status);
    throw e;
  }
}
