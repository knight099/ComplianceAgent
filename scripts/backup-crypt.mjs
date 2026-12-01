#!/usr/bin/env node
// Authenticated backup encryption: AES-256-GCM in 1 MiB chunks (a STREAM construction).
//   node scripts/backup-crypt.mjs encrypt <passphrase-file> < plain > backup
//   node scripts/backup-crypt.mjs decrypt <passphrase-file> < backup > plain
//
// File: header (magic, version, scrypt N/r/p, 16-byte salt, 8-byte nonce prefix), then chunks of
// [4-byte length][ciphertext][16-byte tag]. Each chunk's nonce is the prefix plus its counter, and
// its additional data is the whole header, the counter and a final-chunk flag. So any change,
// reordering, truncation or appended data fails authentication. Decrypt writes a chunk only after
// its tag verifies and exits non-zero if the stream ends without a valid final chunk, so a restore
// that runs with pipefail stops before applying anything.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { readFileSync } from "node:fs";

const MAGIC = Buffer.from("COMPLYOS-BKP\0\0\0\x02");
const CHUNK = 1 << 20;
const N = 1 << 15, R = 8, P = 1;
const HEADER = MAGIC.length + 12 + 16 + 8;

function key(passFile, salt, n, r, p) {
  const pass = readFileSync(passFile, "utf8").trim();
  if (pass.length < 16) throw Error("The passphrase file must hold at least 16 characters");
  return scryptSync(pass, salt, 32, { N: n, r, p, maxmem: 256 * n * r * 2 });
}
const aad = (header, i, final) => {
  const b = Buffer.alloc(9);
  b.writeBigUInt64BE(BigInt(i));
  b[8] = final ? 1 : 0;
  return Buffer.concat([header, b]);
};
const nonce = (prefix, i) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(i);
  return Buffer.concat([prefix, b]);
};

async function* chunks(stream, size) {
  let buf = Buffer.alloc(0);
  for await (const c of stream) {
    buf = Buffer.concat([buf, c]);
    while (buf.length >= size) {
      yield buf.subarray(0, size);
      buf = buf.subarray(size);
    }
  }
  yield buf;
}
const write = (b) => new Promise((ok, fail) => process.stdout.write(b, (e) => (e ? fail(e) : ok())));

export async function encrypt(passFile, input = process.stdin, out = write) {
  const salt = randomBytes(16), prefix = randomBytes(8);
  const params = Buffer.alloc(12);
  params.writeUInt32BE(N, 0); params.writeUInt32BE(R, 4); params.writeUInt32BE(P, 8);
  const header = Buffer.concat([MAGIC, params, salt, prefix]);
  const k = key(passFile, salt, N, R, P);
  await out(header);
  // Look one chunk ahead so the last chunk can be marked final.
  let i = 0, prev = null;
  for await (const c of chunks(input, CHUNK)) {
    if (prev !== null) await out(seal(k, header, prefix, i++, prev, false));
    prev = Buffer.from(c);
  }
  await out(seal(k, header, prefix, i, prev ?? Buffer.alloc(0), true));
}

function seal(k, header, prefix, i, plain, final) {
  if (i >= 2 ** 32) throw Error("Backup too large");
  const c = createCipheriv("aes-256-gcm", k, nonce(prefix, i));
  c.setAAD(aad(header, i, final));
  const body = Buffer.concat([c.update(plain), c.final()]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length + (final ? 0x80000000 : 0));
  return Buffer.concat([len, body, c.getAuthTag()]);
}

export async function decrypt(passFile, input = process.stdin, out = write) {
  let buf = Buffer.alloc(0), header = null, k = null, prefix = null, i = 0, done = false;
  for await (const c of input) {
    buf = Buffer.concat([buf, c]);
    if (!header) {
      if (buf.length < HEADER) continue;
      header = buf.subarray(0, HEADER);
      if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw Error("Not a ComplyOS authenticated backup");
      const n = header.readUInt32BE(MAGIC.length), r = header.readUInt32BE(MAGIC.length + 4), p = header.readUInt32BE(MAGIC.length + 8);
      if (n > 1 << 20 || r > 32 || p > 16) throw Error("Unsupported key parameters");
      k = key(passFile, header.subarray(MAGIC.length + 12, MAGIC.length + 28), n, r, p);
      prefix = header.subarray(MAGIC.length + 28, HEADER);
      header = Buffer.from(header);
      buf = buf.subarray(HEADER);
    }
    while (buf.length >= 4) {
      if (done) throw Error("Data after the final chunk: the backup was altered");
      const word = buf.readUInt32BE(0);
      const final = word >= 0x80000000, len = word % 0x80000000;
      if (len > CHUNK) throw Error("Invalid chunk length: the backup was altered");
      if (buf.length < 4 + len + 16) break;
      const d = createDecipheriv("aes-256-gcm", k, nonce(prefix, i));
      d.setAAD(aad(header, i, final));
      d.setAuthTag(buf.subarray(4 + len, 4 + len + 16));
      let plain;
      try {
        plain = Buffer.concat([d.update(buf.subarray(4, 4 + len)), d.final()]);
      } catch {
        throw Error("Authentication failed: wrong passphrase, or the backup was altered");
      }
      await out(plain);
      buf = buf.subarray(4 + len + 16);
      i++;
      done = final;
    }
  }
  if (!header) throw Error("Not a ComplyOS authenticated backup");
  if (!done || buf.length) throw Error("The backup is truncated or has trailing data");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [mode, passFile] = process.argv.slice(2);
  if (!["encrypt", "decrypt"].includes(mode) || !passFile) {
    console.error("Usage: backup-crypt.mjs encrypt|decrypt <passphrase-file>");
    process.exit(2);
  }
  (mode === "encrypt" ? encrypt(passFile) : decrypt(passFile)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
