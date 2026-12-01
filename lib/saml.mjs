// SAML 2.0 single sign-on (service provider). Signature, audience, timing and replay checks
// are done by @node-saml/node-saml; this module adds configuration, a database-backed cache
// (so replayed assertions are refused across restarts) and the mapping to ComplyOS operators.
import { readFileSync } from "node:fs";
import { SAML, ValidateInResponseTo } from "@node-saml/node-saml";
import { scopedQuery, organizationTransaction } from "./store.mjs";
import { newSecret } from "./identities.mjs";

export function samlConfig(env = process.env) {
  if (env.AUTH_MODE !== "saml") return null;
  if (!env.SAML_CONFIG_FILE) throw Error("Set SAML_CONFIG_FILE when AUTH_MODE=saml");
  const c = JSON.parse(readFileSync(env.SAML_CONFIG_FILE, "utf8"));
  const base = String(c.publicUrl ?? env.PUBLIC_URL ?? "").replace(/\/$/, "");
  if (!/^https?:\/\//.test(base)) throw Error("SAML needs publicUrl in the config or PUBLIC_URL");
  if (typeof c.entryPoint !== "string" || !c.entryPoint.startsWith("https://")) throw Error("SAML entryPoint must be the identity provider's HTTPS sign-in URL");
  if (!c.idpCert) throw Error("SAML idpCert (the identity provider's signing certificate) is required");
  if (typeof c.idpIssuer !== "string" || !c.idpIssuer) throw Error("SAML idpIssuer (the identity provider's entity ID) is required");
  return {
    organization: c.organization ?? "installation",
    entityId: c.entityId ?? base + "/api/saml/metadata",
    acsUrl: base + "/api/saml/acs",
    entryPoint: c.entryPoint,
    idpIssuer: c.idpIssuer,
    idpCert: c.idpCert,
    jitRole: ["reviewer", "analyst"].includes(c.jitRole) ? c.jitRole : null,
    secure: base.startsWith("https://"),
    // Sign-in started at the identity provider (no request from ComplyOS) is off unless enabled.
    allowIdpInitiated: c.allowIdpInitiated === true,
  };
}

// Cache used for request IDs and assertion replay protection.
function dbCache(org, ttlMs) {
  const q = (sql, params) => scopedQuery("assessment", org, sql, [org, ...params]).then((r) => r.rows);
  return {
    async saveAsync(key, value) {
      await q("INSERT INTO saml_cache(organization_id,key,value,expires_at) VALUES ($1,$2,$3, now() + make_interval(secs => $4)) ON CONFLICT (organization_id,key) DO UPDATE SET value=excluded.value",
        [key, value, ttlMs / 1000]);
      return { value, createdAt: Date.now() };
    },
    async getAsync(key) {
      return (await q("SELECT value FROM saml_cache WHERE organization_id=$1 AND key=$2 AND expires_at > now()", [key]))[0]?.value ?? null;
    },
    async removeAsync(key) {
      if (key === null) return null;
      return (await q("DELETE FROM saml_cache WHERE organization_id=$1 AND key=$2 RETURNING value", [key]))[0]?.value ?? null;
    },
    async consumeAsync(key) {
      return (await q("DELETE FROM saml_cache WHERE organization_id=$1 AND key=$2 AND expires_at > now() RETURNING value", [key]))[0]?.value ?? null;
    },
    async saveIfAbsentAsync(key, value, expiresAtMs) {
      await q("DELETE FROM saml_cache WHERE organization_id=$1 AND key=$2 AND expires_at <= now()", [key]);
      const rows = await q("INSERT INTO saml_cache(organization_id,key,value,expires_at) VALUES ($1,$2,$3,to_timestamp($4 / 1000.0)) ON CONFLICT DO NOTHING RETURNING key",
        [key, value, expiresAtMs]);
      return rows.length === 1;
    },
  };
}

export function samlProvider(config) {
  return new SAML({
    entryPoint: config.entryPoint,
    issuer: config.entityId,
    audience: config.entityId,
    callbackUrl: config.acsUrl,
    idpCert: config.idpCert,
    idpIssuer: config.idpIssuer,
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: false,
    acceptedClockSkewMs: 120000,
    maxAssertionAgeMs: 10 * 60 * 1000,
    rejectReplayedAssertions: true,
    validateInResponseTo: config.allowIdpInitiated ? ValidateInResponseTo.ifPresent : ValidateInResponseTo.always,
    requestIdExpirationPeriodMs: 10 * 60 * 1000,
    cacheProvider: dbCache(config.organization, 10 * 60 * 1000),
    identifierFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
    disableRequestedAuthnContext: true,
  });
}

// Only relative paths inside the app are accepted as the place to return to.
export function safeReturn(path) {
  return typeof path === "string" && /^\/(?!\/)[A-Za-z0-9/_.?=&%#-]*$/.test(path) ? path : "/";
}

export class SsoError extends Error {}

// Maps a verified SAML profile to an active ComplyOS operator, creating one if JIT is enabled.
export async function operatorForProfile(config, profile) {
  const name = String(profile?.nameID ?? "").trim();
  if (!/^[A-Za-z0-9_.@+-]{1,120}$/.test(name)) throw new SsoError("The identity provider sent an unusable user name");
  const find = () => scopedQuery("assessment", config.organization,
    "SELECT name, active FROM public.scim_users(NULL, NULL) WHERE lower(name)=lower($1) UNION ALL SELECT name, true FROM public.org_identities() WHERE kind='operator' AND revoked_at IS NULL AND lower(name)=lower($1)",
    [name]).then((r) => r.rows);
  let rows = await find();
  if (!rows.some((r) => r.active) && config.jitRole && !rows.length) {
    await organizationTransaction("assessment", config.organization, (db) =>
      db.query("SELECT public.sso_provision($1,$2,$3)", [name, config.jitRole, newSecret().secretHash]));
    rows = await find();
  }
  const active = rows.find((r) => r.active);
  if (!active) throw new SsoError("Your account is not enabled in ComplyOS. Ask your administrator.");
  return active.name;
}
