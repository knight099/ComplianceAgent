import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { Readable } from "node:stream";
import { decrypt, encrypt } from "../scripts/backup-crypt.mjs";

const dir = mkdtempSync(join(tmpdir(), "bkp-"));
const pass = join(dir, "key");
writeFileSync(pass, randomBytes(32).toString("hex") + "\n");
const other = join(dir, "other");
writeFileSync(other, randomBytes(32).toString("hex"));

async function enc(plain, file = pass) {
  const parts = [];
  await encrypt(file, Readable.from([plain]), async (b) => parts.push(Buffer.from(b)));
  return Buffer.concat(parts);
}
async function dec(blob, file = pass) {
  const parts = [];
  // Feed in odd-sized pieces to exercise buffering.
  const pieces = [];
  for (let i = 0; i < blob.length; i += 77777) pieces.push(blob.subarray(i, i + 77777));
  await decrypt(file, Readable.from(pieces), async (b) => parts.push(Buffer.from(b)));
  return Buffer.concat(parts);
}

test("round trip across several chunks, and an empty input", async () => {
  const plain = randomBytes(2.5 * (1 << 20));
  assert.ok((await dec(await enc(plain))).equals(plain));
  assert.equal((await dec(await enc(Buffer.alloc(0)))).length, 0);
});

test("any change, truncation, reordering, extra data or wrong passphrase fails", async () => {
  const plain = randomBytes(2.2 * (1 << 20));
  const blob = await enc(plain);
  const flipped = Buffer.from(blob);
  flipped[blob.length - 100] ^= 1;
  await assert.rejects(dec(flipped), /Authentication failed/);
  const header = Buffer.from(blob);
  header[20] ^= 1; // scrypt parameters / salt are bound into every chunk
  await assert.rejects(dec(header));
  const chunk = 4 + (1 << 20) + 16, head = 16 + 12 + 16 + 8;
  await assert.rejects(dec(blob.subarray(0, head + chunk * 2)), /truncated/, "dropping the final chunk is detected");
  const swapped = Buffer.concat([blob.subarray(0, head), blob.subarray(head + chunk, head + 2 * chunk), blob.subarray(head, head + chunk), blob.subarray(head + 2 * chunk)]);
  await assert.rejects(dec(swapped), /Authentication failed/);
  await assert.rejects(dec(Buffer.concat([blob, Buffer.from("extra")])), /final chunk|trailing/);
  await assert.rejects(dec(blob, other), /Authentication failed/);
  await assert.rejects(dec(Buffer.from("Salted__xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx")), /Not a ComplyOS/);
  const short = join(dir, "short");
  writeFileSync(short, "abc");
  await assert.rejects(enc(Buffer.from("x"), short), /at least 16/);
});

test("command line: encrypt and decrypt through pipes; a damaged file exits non-zero", () => {
  const plain = randomBytes(300000);
  const blob = execFileSync(process.execPath, ["scripts/backup-crypt.mjs", "encrypt", pass], { input: plain, maxBuffer: 1 << 24 });
  assert.ok(!blob.includes(plain.subarray(0, 64)), "ciphertext does not contain the plaintext");
  assert.ok(execFileSync(process.execPath, ["scripts/backup-crypt.mjs", "decrypt", pass], { input: blob, maxBuffer: 1 << 24 }).equals(plain));
  const bad = Buffer.from(blob);
  bad[bad.length - 1] ^= 1;
  const r = spawnSync(process.execPath, ["scripts/backup-crypt.mjs", "decrypt", pass], { input: bad });
  assert.equal(r.status, 1);
  assert.match(r.stderr.toString(), /Authentication failed/);
});
