// Key-based relay authentication. The relay signs every request with its Ed25519 private key:
//   payload = METHOD \n PATH?QUERY \n TIMESTAMP \n NONCE \n SHA256(BODY)
// Headers: X-ComplyOS-Key (key ID), X-ComplyOS-Timestamp (unix seconds), X-ComplyOS-Nonce,
// X-ComplyOS-Signature (base64). Requests older than 5 minutes or with a reused nonce are refused.
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { database, scopedQuery } from "./store.mjs";
import { newSecret } from "./identities.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const spkiPrefix = Buffer.from("302a300506032b6570032100", "hex");
export const keyIdOf = (raw) => sha(raw).slice(0, 32);
export const signingPayload = (method, path, timestamp, nonce, bodyHash) => [method.toUpperCase(), path, timestamp, nonce, bodyHash].join("\n");

export function publicKeyFromRaw(base64) {
  const raw = Buffer.from(base64, "base64");
  if (raw.length !== 32) throw Error("Ed25519 public keys are 32 bytes");
  return createPublicKey({ key: Buffer.concat([spkiPrefix, raw]), format: "der", type: "spki" });
}

const MAX_SIGNED_BODY = 16 * 1024 * 1024;

export async function signedRelay(req, now = Date.now()) {
  const keyId = req.headers.get("x-complyos-key");
  const ts = req.headers.get("x-complyos-timestamp");
  const nonce = req.headers.get("x-complyos-nonce");
  const signature = req.headers.get("x-complyos-signature");
  if (!keyId || !ts || !nonce || !signature) return null;
  if (!/^[a-f0-9]{32}$/.test(keyId) || !/^\d{10}$/.test(ts) || !/^[A-Za-z0-9_-]{16,64}$/.test(nonce)) return null;
  if (Math.abs(now / 1000 - Number(ts)) > 300) return null;
  // Bounded read: no relay upload is larger than 16 MB.
  if (Number(req.headers.get("content-length") ?? 0) > MAX_SIGNED_BODY) return null;
  // Read a copy of the body (the route reads the original). Stop past the cap without cancelling:
  // cancelling one branch of a cloned body waits for the other branch, which the route owns.
  const chunks = [];
  let size = 0;
  const reader = req.clone().body?.getReader();
  for (;;) {
    if (!reader) break;
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_SIGNED_BODY) {
      reader.releaseLock();
      return null;
    }
    chunks.push(value);
  }
  const body = Buffer.concat(chunks);
  const url = new URL(req.url);
  const payload = signingPayload(req.method, url.pathname + url.search, ts, nonce, sha(body));
  // 1. Check the signature against the active key, without writing anything.
  const { rows: [key] } = await database().query("SELECT public.relay_public_key($1) AS public_key", [keyId]);
  if (!key?.public_key) return null;
  let ok = false;
  try {
    ok = verify(null, Buffer.from(payload), publicKeyFromRaw(key.public_key), Buffer.from(signature, "base64"));
  } catch {}
  if (!ok) return null;
  // 2. Only a correctly signed request consumes its nonce (replay protection).
  const { rows } = await database().query("SELECT * FROM public.authenticate_relay_key($1,$2)", [keyId, nonce]);
  const relay = rows[0];
  if (!relay) return null;
  const { public_key, ...identity } = relay;
  return { ...identity, via: "relay-key", keyId };
}

export async function createEnrollmentToken(admin, { name, source, executor = false, hours = 24 }) {
  if (!/^[A-Za-z0-9_.@+-]{1,120}$/.test(name ?? "")) throw Error("Invalid relay name");
  if (typeof source !== "string" || !source.trim() || source.length > 200) throw Error("Invalid source");
  const h = Math.min(Math.max(Number(hours) || 24, 1), 168);
  const token = "enr_" + randomBytes(32).toString("base64url");
  await scopedQuery("assessment", admin.organization_id,
    `INSERT INTO relay_enrollment_tokens(organization_id,token_hash,relay_name,source,executor,created_by,expires_at)
     VALUES ($1,$2,$3,$4,$5,$6, clock_timestamp() + make_interval(hours => $7))`,
    [admin.organization_id, sha(token), name, source.trim(), executor === true, admin.name, h]);
  return { token, name, source: source.trim(), executor: executor === true, expiresInHours: h };
}

export async function enrollRelay({ token, publicKey, hostname }) {
  if (typeof token !== "string" || !/^enr_[A-Za-z0-9_-]{43}$/.test(token)) throw Object.assign(Error("Invalid enrollment token"), { status: 401 });
  let raw;
  try {
    publicKeyFromRaw(publicKey);
    raw = Buffer.from(publicKey, "base64");
  } catch {
    throw Object.assign(Error("publicKey must be a base64 Ed25519 public key"), { status: 400 });
  }
  const keyId = keyIdOf(raw);
  try {
    const { rows } = await database().query("SELECT * FROM public.relay_enroll($1,$2,$3,$4,$5)",
      [sha(token), keyId, raw.toString("base64"), String(hostname ?? "").slice(0, 200), newSecret().secretHash]);
    return { keyId, relayName: rows[0].relay_name, source: rows[0].source, executor: rows[0].executor };
  } catch (e) {
    if (e.code === "28000") throw Object.assign(Error("Enrollment token invalid, used or expired"), { status: 401 });
    if (e.code === "23505") throw Object.assign(Error("A relay with this name or key already exists"), { status: 409 });
    throw e;
  }
}

export async function listRelayKeys(org) {
  const { rows } = await scopedQuery("assessment", org,
    "SELECT key_id, relay_name, hostname, created_at, revoked_at FROM relay_keys WHERE organization_id=$1 ORDER BY created_at DESC", [org]);
  return rows;
}
