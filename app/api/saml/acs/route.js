import { samlConfig, samlProvider, safeReturn, operatorForProfile, SsoError } from "../../../../lib/saml.mjs";
import { createSession, sessionCookie } from "../../../../lib/sessions.mjs";
import { log } from "../../../../lib/log.mjs";

export const dynamic = "force-dynamic";

function page(status, message) {
  return new Response(`<!doctype html><meta charset="utf-8"><title>Sign-in</title><p>${message.replace(/[<>&]/g, "")}</p><p><a href="/api/saml/login">Try again</a></p>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

// The identity provider posts the signed SAML response here.
export async function POST(req) {
  const config = samlConfig();
  if (!config) return new Response(null, { status: 404 });
  const form = await req.formData();
  const SAMLResponse = form.get("SAMLResponse");
  if (typeof SAMLResponse !== "string" || SAMLResponse.length > 512 * 1024) return page(400, "Missing sign-in response.");
  let profile;
  try {
    ({ profile } = await samlProvider(config).validatePostResponseAsync({ SAMLResponse }));
  } catch (e) {
    log("warn", "saml sign-in rejected", { requestId: req.headers.get("x-request-id"), reason: String(e.message).slice(0, 200) });
    return page(401, "Sign-in could not be verified.");
  }
  try {
    const name = await operatorForProfile(config, profile);
    const session = await createSession(config.organization, name);
    log("info", "saml sign-in", { organization: config.organization, operator: name });
    return new Response(null, {
      status: 303,
      headers: { Location: safeReturn(form.get("RelayState")), "Set-Cookie": sessionCookie(session.value, session.maxAge, config.secure), "Cache-Control": "no-store" },
    });
  } catch (e) {
    if (e instanceof SsoError) return page(403, e.message);
    throw e;
  }
}
