import { samlConfig } from "../../../../lib/saml.mjs";
import { endSession, sessionOperator, cookieName } from "../../../../lib/sessions.mjs";

export const dynamic = "force-dynamic";

export async function POST(req) {
  const config = samlConfig();
  if (!config) return new Response(null, { status: 404 });
  const operator = await sessionOperator(req);
  if (operator) await endSession(req, operator.organization_id);
  return new Response(null, { status: 303, headers: { Location: "/signed-out", "Set-Cookie": `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` } });
}
