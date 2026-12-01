import { mayRunAudits, requireOperator, roleRequired } from "../../../../lib/auth.mjs";
import { readJson } from "../../../../lib/read-json.mjs";
import { approvePlan, auditStatus } from "../../../../lib/audit-workflow.mjs";

export const dynamic = "force-dynamic";
const reply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  return reply(await auditStatus(operator.organization_id));
}

// POST {op:"approve_plan", plan, docs}
export async function POST(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const { value, error } = await readJson(req, 512 * 1024);
  if (error) return error;
  if (value?.op !== "approve_plan") return reply({ error: "Unknown operation" }, 400);
  if (!mayRunAudits(operator)) return roleRequired("Approving an audit plan");
  try {
    return reply(await approvePlan(operator, value), 201);
  } catch (e) {
    return reply({ error: e.message }, 400);
  }
}
