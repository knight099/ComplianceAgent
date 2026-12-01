import { samlConfig } from "../../../../lib/saml.mjs";
import { endSession, sessionOperator, cookieName } from "../../../../lib/sessions.mjs";

export const dynamic = "force-dynamic";

export async function POST(req) {
  const config = samlConfig();
  if (!config) return new Response(null, { status: 404 });
  // Only this site may sign someone out (no cross-site logout).
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  let same = false;
  try { same = !origin || (origin !== "null" && new URL(origin).host === host); } catch {}
  if (!same) return new Response(null, { status: 403 });
  const operator = await sessionOperator(req);
  if (operator) await endSession(req, operator.organization_id);
  return new Response(null, { status: 303, headers: { Location: "/signed-out", "Set-Cookie": `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` } });
}
