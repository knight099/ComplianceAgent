import { requireOperator } from "../../../../lib/auth.mjs";
import { readJson } from "../../../../lib/read-json.mjs";
import { AdminError, isAdmin } from "../../../../lib/admin.mjs";
import { assignSource, connectForTeam, createTeam, enrollLaptopForTeam, setTeamMember, teamCompliance } from "../../../../lib/teams.mjs";

export const dynamic = "force-dynamic";
const reply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

// GET: each team the caller can see, with its systems and what is open.
export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  return reply({ teams: await teamCompliance(operator), admin: isAdmin(operator), you: operator.name });
}

// POST:
//   admins:        {op:"create_team", id, name} | {op:"set_member", team, operator, role:"manager"|"member"|null}
//                  | {op:"assign_source", source, team|null}
//   team managers: {op:"connect", team, system, value, executor?} | {op:"enroll", team, device, owner?, folders?}
export async function POST(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const { value, error } = await readJson(req);
  if (error) return error;
  try {
    switch (value?.op) {
      case "create_team": return reply(await createTeam(operator, value), 201);
      case "set_member": return reply(await setTeamMember(operator, value));
      case "assign_source": return reply(await assignSource(operator, value));
      case "connect": return reply(await connectForTeam(operator, value), 201);
      case "enroll": return reply(await enrollLaptopForTeam(operator, value), 201);
      default: return reply({ error: "Unknown operation" }, 400);
    }
  } catch (e) {
    if (e instanceof AdminError) return reply({ error: e.message }, e.status ?? 400);
    if (e.code === "23505") return reply({ error: "That name is already in use" }, 409);
    throw e;
  }
}
