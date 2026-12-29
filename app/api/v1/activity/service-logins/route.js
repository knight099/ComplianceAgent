// POST {source, roles}: the database logins that belong to applications, so bulk reads by them are
// not flagged. Admin only; recorded in the admin log.
import { requireOperator } from "../../../../../lib/auth.mjs";
import { isAdmin } from "../../../../../lib/admin.mjs";
import { readJson } from "../../../../../lib/read-json.mjs";
import { organizationTransaction } from "../../../../../lib/store.mjs";

export const dynamic = "force-dynamic";
const reply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  if (!isAdmin(operator)) return reply({ error: "Needs an individual account with the admin role" }, 403);
  const { value, error } = await readJson(req);
  if (error) return error;
  const source = typeof value?.source === "string" ? value.source : "";
  const list = Array.isArray(value?.roles) ? value.roles : null;
  if (!/^[A-Za-z0-9_.:@/-]{1,160}$/.test(source) || !list || list.length > 500 || !list.every((r) => typeof r === "string" && /^[^\s\0]{1,128}$/.test(r)))
    return reply({ error: "Give the database name and a list of logins (no spaces)" }, 400);
  const roles = [...new Set(list)];
  await organizationTransaction("assessment", operator.organization_id, async (db) => {
    await db.query(
      `INSERT INTO connection_mappings(organization_id,source,mapping,updated_by) VALUES ($1,$2,$3,$4)
       ON CONFLICT (organization_id,source) DO UPDATE SET mapping=EXCLUDED.mapping, updated_by=EXCLUDED.updated_by, updated_at=clock_timestamp()`,
      [operator.organization_id, "service-logins:" + source, JSON.stringify({ roles }), operator.name]);
    await db.query("INSERT INTO admin_events(organization_id,actor,action,target,detail) VALUES ($1,$2,$3,$4,$5)",
      [operator.organization_id, operator.name, "set_service_logins", source, JSON.stringify({ roles: roles.length })]);
  });
  return reply({ ok: true, roles });
}
