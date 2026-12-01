// Ed25519 signing for audit reports.
// The private key comes from REPORT_SIGNING_KEY_FILE (PEM). If unset, a key is created once in
// the app's data directory; for production, provide a key from your secrets manager or HSM export.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

let cached;
export function signingKey(env = process.env) {
  if (cached) return cached;
  const file = env.REPORT_SIGNING_KEY_FILE || join(env.DATA_DIR || ".data", "report-signing-key.pem");
  if (!existsSync(file)) {
    if (env.REPORT_SIGNING_KEY_FILE) throw Error("REPORT_SIGNING_KEY_FILE does not exist");
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const { privateKey } = generateKeyPairSync("ed25519");
    try {
      writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
    } catch (e) {
      if (e.code !== "EEXIST") throw e; // another app replica created it first; use that one
    }
  }
  const privateKey = createPrivateKey(readFileSync(file));
  if (privateKey.asymmetricKeyType !== "ed25519") throw Error("The report signing key must be Ed25519");
  const publicKey = createPublicKey(privateKey);
  const publicPem = publicKey.export({ type: "spki", format: "pem" });
  const keyId = createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex").slice(0, 16);
  cached = { privateKey, publicKey, publicPem, keyId };
  rememberPublicKey(keyId, publicPem, env);
  return cached;
}
export function resetSigningKey() {
  cached = undefined;
}

// Key ring: the public key of every signing key this installation has used, by key ID. When the
// signing key is rotated, reports and vault checkpoints signed with the old key still verify.
// Kept on disk next to the key (REPORT_SIGNING_KEYRING_DIR, default <data>/signing-keys), never
// in the database, so someone with only database access cannot add a key of their own.
export function keyringDir(env = process.env) {
  return env.REPORT_SIGNING_KEYRING_DIR || join(env.DATA_DIR || ".data", "signing-keys");
}
function rememberPublicKey(keyId, publicPem, env) {
  try {
    const dir = keyringDir(env);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, keyId + ".pem"), publicPem, { flag: "wx", mode: 0o644 });
  } catch (e) {
    if (e.code !== "EEXIST" && e.code !== "EROFS" && e.code !== "EACCES") throw e;
  }
}
// All trusted public keys: { keyId: pem }. The current key is always included.
export function publicKeys(env = process.env) {
  const current = signingKey(env);
  const out = {};
  const dir = keyringDir(env);
  if (existsSync(dir))
    for (const f of readdirSync(dir)) {
      if (!/^[0-9a-f]{16}\.pem$/.test(f)) continue;
      const pem = readFileSync(join(dir, f), "utf8");
      try {
        const der = createPublicKey(pem).export({ type: "spki", format: "der" });
        const id = createHash("sha256").update(der).digest("hex").slice(0, 16);
        if (id === f.slice(0, 16)) out[id] = pem; // the file name must match the key it holds
      } catch {}
    }
  out[current.keyId] = current.publicPem;
  return out;
}

export const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

export function signReport(pdf, env) {
  const key = signingKey(env);
  return { sha256: sha256(pdf), signature: sign(null, pdf, key.privateKey).toString("base64"), keyId: key.keyId, algorithm: "Ed25519" };
}

export function verifyReport(pdf, signatureBase64, publicPem) {
  try {
    return verify(null, pdf, createPublicKey(publicPem), Buffer.from(signatureBase64, "base64"));
  } catch {
    return false;
  }
}
