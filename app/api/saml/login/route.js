import { samlConfig, samlProvider, safeReturn } from "../../../../lib/saml.mjs";

export const dynamic = "force-dynamic";

export async function GET(req) {
  const config = samlConfig();
  if (!config) return new Response("Single sign-on is not enabled", { status: 404 });
  const back = safeReturn(new URL(req.url).searchParams.get("return"));
  const url = await samlProvider(config).getAuthorizeUrlAsync(back, {});
  return Response.redirect(url, 302);
}
