import { requireOperator } from "../../../../lib/auth.mjs";
import { visible, visibleSources } from "../../../../lib/teams.mjs";
import { readJson } from "../../../../lib/read-json.mjs";
import {
  RemovalError, actions, decideRemoval, individualSignIn, listRemovals, mayApprove, proposeRemoval, proposeSharingFix,
} from "../../../../lib/access-removals.mjs";

export const dynamic = "force-dynamic";
const reply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const employee = new URL(req.url).searchParams.get("employee") ?? undefined;
  const mine = await visibleSources(operator);
  const removals = (await listRemovals(operator.organization_id, employee)).filter((r) => visible(mine, r.source));
  const approver = mayApprove(operator);
  return reply({
    can_propose: individualSignIn(),
    can_approve: approver,
    actions,
    removals: removals.map((r) => ({ ...r, can_decide: approver && r.state === "proposed" && r.proposer !== operator.name })),
  });
}

// POST {op:"propose", employee, system, source, reason} | {op:"propose_sharing", source, driveId, itemId, reason} | {op:"approve"|"reject", id, note}
export async function POST(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const { value, error } = await readJson(req);
  if (error) return error;
  try {
    // Team members act only on their own team's systems.
    const mine = await visibleSources(operator);
    if (["propose", "propose_sharing"].includes(value?.op) && !visible(mine, value.source))
      return reply({ error: "That system belongs to another team" }, 403);
    if (value?.op === "propose") return reply(await proposeRemoval(operator, value), 201);
    if (value?.op === "propose_sharing") return reply(await proposeSharingFix(operator, value), 201);
    if (value?.op === "approve" || value?.op === "reject") {
      if (typeof value.id !== "string" || !/^[0-9a-f-]{36}$/i.test(value.id)) return reply({ error: "Invalid removal ID" }, 400);
      return reply(await decideRemoval(operator, { id: value.id, decision: value.op, note: value.note }));
    }
    return reply({ error: "Unknown operation" }, 400);
  } catch (e) {
    if (e instanceof RemovalError) return reply({ error: e.message }, e.status);
    throw e;
  }
}
