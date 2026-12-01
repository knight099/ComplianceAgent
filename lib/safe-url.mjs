// Direct connections make the ComplyOS server reach addresses an administrator typed. Unless the
// server runs inside the customer's own network (COMPLYOS_PRIVATE_NETWORK=1, set by ./setup.sh for a
// self-hosted install), only public hosts are allowed, and the host name is resolved and checked
// too, so a name that points at a private address cannot reach the server's own network.
import { isIP } from "node:net";
import { lookup } from "node:dns/promises";

const PRIVATE_V4 = [/^0\./, /^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^192\.0\.0\./, /^192\.0\.2\./,
  /^198\.(1[89])\./, /^198\.51\.100\./, /^203\.0\.113\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, /^(22[4-9]|2[3-5]\d)\./];
export function privateAddress(ip) {
  const v = isIP(ip);
  if (v === 4) return PRIVATE_V4.some((r) => r.test(ip));
  if (v === 6) {
    const a = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
    if (mapped) return privateAddress(mapped[1]);
    return a === "::" || a === "::1" || /^f[cd]/.test(a) || /^fe[89ab]/.test(a) || /^ff/.test(a) || a.startsWith("64:ff9b:") || a.startsWith("2001:db8:");
  }
  return true;
}
export const privateNetworkAllowed = (env = process.env) => env.COMPLYOS_PRIVATE_NETWORK === "1";

// Syntax check (no network): https only, a real host name, no private literal address.
export function publicHttpsOrigin(value, what = "URL", env = process.env) {
  let u;
  try {
    u = new URL(value);
  } catch {
    throw Error(`${what} is not a valid address`);
  }
  if (u.protocol !== "https:" || u.username || u.password) throw Error(`${what} must be an https:// address`);
  checkHostSyntax(u.hostname, what, env);
  return u.origin;
}

export function checkHostSyntax(hostname, what = "Host", env = process.env) {
  const host = String(hostname ?? "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host.length > 253 || /[\s/@]/.test(host)) throw Error(`${what} is not a valid host name`);
  if (privateNetworkAllowed(env)) return host;
  const literal = isIP(host);
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || (!host.includes(".") && !literal))
    throw Error(`${what} must be a public host name. For a system inside your network, use a relay.`);
  if (literal && privateAddress(host)) throw Error(`${what} is a private address. For a system inside your network, use a relay.`);
  return host;
}

// Resolves the name and refuses it if any address is private (checked right before connecting).
export async function assertReachableHost(hostname, what = "Host", env = process.env, resolve = lookup) {
  const host = checkHostSyntax(hostname, what, env);
  if (privateNetworkAllowed(env) || isIP(host)) return host;
  let addresses;
  try {
    addresses = await resolve(host, { all: true, verbatim: true });
  } catch {
    throw Error(`${what} ${host} could not be found`);
  }
  if (!addresses.length || addresses.some((a) => privateAddress(a.address)))
    throw Error(`${what} ${host} points to a private address. For a system inside your network, use a relay.`);
  return host;
}
