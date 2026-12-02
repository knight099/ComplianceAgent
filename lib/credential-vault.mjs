// Encrypts the credentials ComplyOS stores for direct connections (AES-256-GCM). The key lives in
// COMPLYOS_SECRET_KEY on the server and never in the database; each secret is bound to its
// organization and connection, so a row copied elsewhere cannot be opened.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export class VaultError extends Error {}
const VERSION = 1;

export function vaultConfigured(env = process.env) {
  return /^[0-9a-f]{64}$/i.test(env.COMPLYOS_SECRET_KEY ?? "");
}
function key(env) {
  if (!vaultConfigured(env)) throw new VaultError("Set COMPLYOS_SECRET_KEY (64 hex characters, e.g. openssl rand -hex 32) to store connections");
  return Buffer.from(env.COMPLYOS_SECRET_KEY, "hex");
}

export function sealSecret(value, context, env = process.env) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(env), iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), body]);
}

export function openSecret(sealed, context, env = process.env) {
  if (!Buffer.isBuffer(sealed) || sealed.length < 30 || sealed[0] !== VERSION) throw new VaultError("Stored credential is unreadable");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key(env), sealed.subarray(1, 13));
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(sealed.subarray(13, 29));
    return JSON.parse(Buffer.concat([decipher.update(sealed.subarray(29)), decipher.final()]).toString("utf8"));
  } catch (e) {
    if (e instanceof VaultError) throw e;
    throw new VaultError("Stored credential could not be opened with this COMPLYOS_SECRET_KEY");
  }
}
