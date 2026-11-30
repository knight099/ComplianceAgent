import { requireOperator } from "../../../../lib/auth.mjs";
import { readJson } from "../../../../lib/read-json.mjs";
import { isAdmin } from "../../../../lib/admin.mjs";
import { frameworkCoverage, removeFramework, saveFramework, signals } from "../../../../lib/frameworks.mjs";

export const dynamic = "force-dynamic";
const reply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  return reply({ frameworks: await frameworkCoverage(operator.organization_id), signals, canEdit: isAdmin(operator) });
}

// Admins: POST {op:"save", framework} | {op:"remove", id}
export async function POST(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  if (!isAdmin(operator)) return reply({ error: "Only administrators can change frameworks" }, 403);
  const { value, error } = await readJson(req, 256 * 1024);
  if (error) return error;
  try {
    if (value?.op === "save") return reply(await saveFramework(operator, value.framework), 201);
    if (value?.op === "remove") return reply({ removed: await removeFramework(operator, value.id) });
    return reply({ error: "Unknown operation" }, 400);
  } catch (e) {
    if (e.message.startsWith("Invalid framework")) return reply({ error: e.message }, 400);
    throw e;
  }
}
