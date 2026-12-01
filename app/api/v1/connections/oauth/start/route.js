import { requireOperator } from "../../../../../../lib/auth.mjs";
import { isAdmin } from "../../../../../../lib/admin.mjs";
import { ConnectionError, appOrigin, authorizeUrl, makeState, providers, redirectUri, validateInput } from "../../../../../../lib/managed-connections.mjs";
import { vaultConfigured } from "../../../../../../lib/credential-vault.mjs";

export const dynamic = "force-dynamic";

// Browser navigation: GET /api/v1/connections/oauth/start?provider=github&org=acme
export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  if (!isAdmin(operator)) return new Response("Connections need an individual account with the admin role", { status: 403 });
  const params = new URL(req.url).searchParams;
  const provider = params.get("provider");
  try {
    if (!vaultConfigured()) throw new ConnectionError("Set COMPLYOS_SECRET_KEY on the server before storing connections");
    if (!providers[provider] || providers[provider].kind === "hr") throw new ConnectionError("Unknown system");
    const { settings } = validateInput(provider, Object.fromEntries(params), "oauth");
    return Response.redirect(authorizeUrl(provider, settings, makeState(operator, provider, settings), redirectUri(req)), 302);
  } catch (e) {
    if (!(e instanceof ConnectionError)) throw e;
    return Response.redirect(appOrigin(req) + "/operations/integrations?connect_error=" + encodeURIComponent(e.message), 302);
  }
}
