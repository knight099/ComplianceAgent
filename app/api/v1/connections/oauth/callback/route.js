import { requireOperator } from "../../../../../../lib/auth.mjs";
import { isAdmin } from "../../../../../../lib/admin.mjs";
import { ConnectionError, appOrigin, createConnection, exchangeCode, readState, redirectUri } from "../../../../../../lib/managed-connections.mjs";

export const dynamic = "force-dynamic";

export async function GET(req) {
  const back = (query) => Response.redirect(appOrigin(req) + "/operations/integrations?" + query, 302);
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  if (!isAdmin(operator)) return new Response("Connections need an individual account with the admin role", { status: 403 });
  const params = new URL(req.url).searchParams;
  if (params.get("error")) return back("connect_error=" + encodeURIComponent("The system did not allow the connection (" + String(params.get("error")).slice(0, 80) + ")"));
  try {
    const state = readState(params.get("state"), operator);
    if (!params.get("code")) throw new ConnectionError("The system returned no authorization");
    const secret = await exchangeCode(state.p, state.s, params.get("code"), redirectUri(req));
    const connection = await createConnection(operator, state.p, "oauth", state.s, secret);
    return back("connected=" + encodeURIComponent(connection.source));
  } catch (e) {
    return back("connect_error=" + encodeURIComponent(e instanceof ConnectionError ? e.message : "Could not complete the connection: " + String(e.message).slice(0, 160)));
  }
}
