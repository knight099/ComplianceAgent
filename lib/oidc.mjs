import { readFile, stat } from "node:fs/promises";

// The config is re-read only when the file changes.
let cachedConfig;
async function oidcConfig(file) {
  const { mtimeMs } = await stat(file);
  if (cachedConfig?.file !== file || cachedConfig.mtimeMs !== mtimeMs)
    cachedConfig = { file, mtimeMs, value: JSON.parse(await readFile(file, "utf8")) };
  return cachedConfig.value;
}
import { createRemoteJWKSet, jwtVerify } from "jose";

let cachedKeys;
const text = value => typeof value === "string" && value.trim().length > 0;
function httpsAddress(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    throw Error("Invalid OIDC address");
  return url;
}

export async function oidcOperator(req) {
  // The login proxy forwards the signed access token as a Bearer credential.
  const match = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(req.headers.get("authorization") ?? "");
  if (!match || match[1].length > 16384) return null;
  try {
    const { issuer, audience, jwksUri, members } = await oidcConfig(process.env.OIDC_CONFIG_FILE);
    httpsAddress(issuer);
    const url = httpsAddress(jwksUri);
    if (!text(audience) || !Array.isArray(members)) return null;
    if (cachedKeys?.uri !== url.href) cachedKeys = { uri: url.href, resolve: createRemoteJWKSet(url) };
    const { payload } = await jwtVerify(match[1], cachedKeys.resolve, {
      issuer, audience, algorithms: ["RS256", "ES256"], typ: "at+jwt",
      requiredClaims: ["exp", "iat", "sub"],
    });
    if (!text(payload.sub)) return null;
    const matches = members.filter(member => member.subject === payload.sub);
    if (matches.length !== 1) return null;
    const [member] = matches;
    if (!text(member.organization) || !["analyst", "reviewer", "admin"].includes(member.role)) return null;
    return { name: payload.sub, expiresAt: payload.exp, organization_id: member.organization, source: null,
      ai_enabled: member.role !== "reviewer", role: member.role, can_approve: member.can_approve === true };
  } catch {
    return null;
  }
}
