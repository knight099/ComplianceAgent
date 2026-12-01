import { oidcOperator } from "./oidc.mjs";
import { identify } from "./identities.mjs";
import { database } from "./store.mjs";
import { sessionOperator } from "./sessions.mjs";
import { signedRelay } from "./relay-keys.mjs";
import { timingSafeEqual, createHash } from "node:crypto";
export function authorized(req, expected) {
  const digest = (s) => createHash("sha256").update(s).digest();
  return (
    expected &&
    timingSafeEqual(
      digest(expected),
      digest(req.headers.get("authorization") || ""),
    )
  );
}
export async function authenticate(req, kind) {
  const mode = process.env.AUTH_MODE || "shared";
  // Enrolled relays sign their requests; this works in every sign-in mode.
  if (kind === "relay" && req.headers.get("x-complyos-signature")) return signedRelay(req);
  if (mode === "oidc" && kind === "operator") return oidcOperator(req);
  // SAML: people sign in through the identity provider and carry a session cookie. Accounts that
  // were given a password (break-glass administrators) can still use it.
  if (mode === "saml" && kind === "operator") {
    if (req.headers.get("authorization")) return identify(database(), kind, req.headers.get("authorization"));
    return sessionOperator(req);
  }
  if (mode === "named" || ((mode === "oidc" || mode === "saml") && kind === "relay"))
    return identify(database(), kind, req.headers.get("authorization") || "");
  if (mode !== "shared") return null;
  const secret =
    kind === "operator"
      ? process.env.OPERATOR_PASSWORD
      : process.env.RELAY_TOKEN;
  const expected =
    kind === "operator"
      ? "Basic " + Buffer.from("operator:" + secret).toString("base64")
      : "Bearer " + secret;
  return secret && authorized(req, expected)
    ? { name: "shared-" + kind, organization_id: "installation", source: null, ai_enabled: kind === "operator" }
    : null;
}
export async function requireOperator(req, { ai = false } = {}) {
  const operator = await authenticate(req, "operator");
  if (!operator)
    return new Response(null, {
      status: 401,
      headers: process.env.AUTH_MODE === "saml" ? {} : { "WWW-Authenticate": process.env.AUTH_MODE === "oidc" ? 'Bearer realm="ComplyOS"' : 'Basic realm="ComplyOS"' },
    });
  // Changes must come from this site. Browsers send Origin on every POST, and cache Basic
  // credentials, so a page on another site must not be able to act with them. Cookie sessions
  // must always carry Origin; API clients without a browser (relays, curl) send none.
  if (!["GET", "HEAD"].includes(req.method)) {
    const origin = req.headers.get("origin");
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    let same = false;
    try {
      same = !!origin && origin !== "null" && new URL(origin).host === host;
    } catch {}
    if ((origin || operator.via === "session") && !same)
      return Response.json({ error: "Cross-site request refused" }, { status: 403 });
  }
  if (ai && !operator.ai_enabled)
    return Response.json(
      { error: "Model access requires the analyst role." },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  return operator;
}

// Roles: reviewers read; analysts and admins also approve audit plans, issue reports and seal
// the vault. In shared-password mode there is one person, who may do everything.
const individual = () => ["named", "oidc", "saml"].includes(process.env.AUTH_MODE);
export function mayRunAudits(operator) {
  return !individual() || ["analyst", "admin"].includes(operator.role);
}
export function roleRequired(what) {
  return Response.json({ error: `${what} needs the analyst or admin role` }, { status: 403, headers: { "Cache-Control": "no-store" } });
}
