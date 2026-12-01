// Dependency-free verification of the evidence vault chain (used by the app and offline).
import { createHash, verify, createPublicKey } from "node:crypto";

export const sha = (s) => createHash("sha256").update(s, "utf8").digest("hex");
export const entryHash = (e) => sha([e.prev_hash, e.seq, e.source_table, e.source_key, e.operation, e.payload_sha256].join("|"));
export const checkpointMessage = (org, seq, head) => `complyos-ledger|${org}|${seq}|${head}`;

export function verifyChain(entries, records, checkpoints = [], publicPem, org) {
  const problems = [];
  let prev = "0".repeat(64);
  const byKey = new Map();
  entries.forEach((e, i) => {
    if (String(i + 1) !== String(e.seq)) problems.push({ seq: e.seq, problem: "missing or reordered entry" });
    if (e.prev_hash !== prev) problems.push({ seq: e.seq, problem: "does not link to the previous entry" });
    if (entryHash(e) !== e.entry_hash) problems.push({ seq: e.seq, problem: "entry was altered" });
    if (e.operation === "purge") byKey.delete(e.source_table + "\u0000" + e.source_key); // deleted under the retention policy
    if (e.snapshot !== null && e.snapshot !== undefined) {
      if (sha(e.snapshot) !== e.payload_sha256) problems.push({ seq: e.seq, problem: "stored snapshot was altered" });
    } else {
      // The latest version of an insert-only record must still hash to what was recorded.
      byKey.set(e.source_table + "\u0000" + e.source_key, e);
    }
    prev = e.entry_hash;
  });
  for (const [k, e] of byKey) {
    const current = records.get(k);
    const hash = current && current.length === 64 && /^[a-f0-9]+$/.test(current) ? current : current ? sha(current) : null;
    if (!hash) problems.push({ seq: e.seq, problem: "record was deleted", table: e.source_table, key: e.source_key });
    else if (hash !== e.payload_sha256) problems.push({ seq: e.seq, problem: "record was changed", table: e.source_table, key: e.source_key });
  }
  const sealed = checkpoints.map((c) => {
    const entry = entries.find((e) => String(e.seq) === String(c.seq));
    const okHead = entry?.entry_hash === c.head_hash;
    let okSig = false;
    try {
      // publicPem is one trusted key, or a key ring { keyId: pem } after key rotation.
      const pem = typeof publicPem === "string" ? publicPem : publicPem?.[c.key_id];
      okSig = !!pem && verify(null, Buffer.from(checkpointMessage(org, c.seq, c.head_hash)), createPublicKey(pem), Buffer.from(c.signature, "base64"));
    } catch {}
    if (!okHead || !okSig) problems.push({ seq: c.seq, problem: okSig ? "checkpoint does not match the chain" : "checkpoint signature invalid" });
    return { seq: c.seq, valid: okHead && okSig };
  });
  return { valid: problems.length === 0, entries: entries.length, head: entries.at(-1)?.entry_hash ?? null, problems, checkpoints: sealed };
}

