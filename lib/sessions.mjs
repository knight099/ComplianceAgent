// Browser sessions after SAML sign-in. The cookie holds a random value; only its hash is stored.
import { createHash, randomBytes } from "node:crypto";
import { database, scopedQuery } from "./store.mjs";

export const cookieName = "complyos_session";
const hash = (v) => createHash("sha256").update(v).digest("hex");
export function sessionMinutes(env = process.env) {
  const n = Number(env.SESSION_TTL_MINUTES ?? 480);
  return Number.isFinite(n) ? Math.min(Math.max(Math.round(n), 5), 1440) : 480;
}

export async function createSession(organization, name) {
  const value = randomBytes(32).toString("base64url");
  const minutes = sessionMinutes();
  await scopedQuery("assessment", organization,
    "INSERT INTO operator_sessions(id_hash,organization_id,name,expires_at) VALUES ($1,$2,$3, clock_timestamp() + make_interval(mins => $4))",
    [hash(value), organization, name, minutes]);
  return { value, maxAge: minutes * 60 };
}

export function readSessionCookie(req) {
  const header = req.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === cookieName) return v.join("=");
  }
  return null;
}

export async function sessionOperator(req) {
  const value = readSessionCookie(req);
  if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value)) return null;
  const { rows } = await database().query("SELECT * FROM public.authenticate_session($1)", [hash(value)]);
  return rows[0] ? { ...rows[0], via: "session" } : null;
}

export async function endSession(req, organization) {
  const value = readSessionCookie(req);
  if (!value) return;
  await scopedQuery("assessment", organization,
    "UPDATE operator_sessions SET revoked_at = clock_timestamp() WHERE id_hash=$1 AND organization_id=$2", [hash(value), organization]);
}

export function sessionCookie(value, maxAge, secure) {
  return `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}
