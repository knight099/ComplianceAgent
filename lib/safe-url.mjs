// Direct connections make the ComplyOS server call addresses an administrator typed. Allow only
// public HTTPS hosts, so a connection cannot be pointed at the server's own network.
import { isIP } from "node:net";

const PRIVATE_V4 = [/^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^0\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./];
export function publicHttpsOrigin(value, what = "URL") {
  let u;
  try {
    u = new URL(value);
  } catch {
    throw Error(`${what} is not a valid address`);
  }
  const host = u.hostname.toLowerCase();
  const literal = isIP(host.replace(/^\[|\]$/g, ""));
  if (u.protocol !== "https:" || u.username || u.password) throw Error(`${what} must be an https:// address`);
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || !host.includes(".") && !literal)
    throw Error(`${what} must be a public host name`);
  if (literal === 4 && PRIVATE_V4.some((r) => r.test(host))) throw Error(`${what} must be a public address`);
  if (literal === 6) throw Error(`${what} must be a host name, not an IPv6 address`);
  return u.origin;
}
