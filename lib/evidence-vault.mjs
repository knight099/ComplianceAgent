// Evidence vault: verify the per-organization hash chain, seal it with signed checkpoints,
// and export it for auditors. The chain itself is written by database triggers (migration 032).
import { sign } from "node:crypto";
import { checkpointMessage, entryHash, sha, verifyChain } from "./vault-verify.mjs";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { organizationTransaction, snapshotTransaction } from "./store.mjs";
import { publicKeys, signingKey } from "./report-signing.mjs";

const keyColumn = (table) => (table === "incident_activity" ? "event_id" : "id");
const scopeOf = (table) => (table === "collected_evidence" ? "evidence" : "assessment");
export { entryHash, checkpointMessage, verifyChain };

// The ledger, its checkpoints and every referenced record, all read from one database snapshot,
// so a change committed during verification cannot make the chain and the records disagree.
async function vaultSnapshot(org, withText) {
  return snapshotTransaction(org, async (db, as) => {
    await db.query("SET LOCAL timezone = 'UTC'");
    await as("assessment");
    const { rows } = await db.query(
      `SELECT seq::text AS seq, source_table, source_key, operation, payload_sha256, snapshot::text AS snapshot, prev_hash, entry_hash, recorded_at
       FROM evidence_ledger e WHERE organization_id=$1 ORDER BY e.seq`, [org]);
    const { rows: checkpoints } = await db.query(
      "SELECT seq::text AS seq, head_hash, signature, key_id, signed_by, created_at FROM ledger_checkpoints c WHERE organization_id=$1 ORDER BY c.seq, c.created_at",
      [org]);
    const records = new Map();
    for (const table of [...new Set(rows.filter((r) => r.snapshot === null).map((r) => r.source_table))]) {
      await as(scopeOf(table));
      const r = await db.query(`SELECT ${keyColumn(table)}::text AS k, to_jsonb(x)::text AS t FROM ${table} x WHERE organization_id=$1`, [org]);
      for (const { k, t } of r.rows) records.set(table + "\u0000" + k, withText ? t : sha(t));
    }
    return { rows, checkpoints, records };
  });
}

// Signed checkpoints can also be written to storage outside the database (VAULT_ANCHOR_DIR, for
// example a mount of S3 Object Lock or other write-once storage). Verification then compares the
// database with those copies, so rewriting the chain and its checkpoints together is still detected.
const anchorDir = (org) => process.env.VAULT_ANCHOR_DIR && join(process.env.VAULT_ANCHOR_DIR, org.replace(/[^A-Za-z0-9_.-]/g, "_"));
function writeAnchor(org, checkpoint) {
  const dir = anchorDir(org);
  if (!dir) return false;
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(join(dir, `${checkpoint.seq}-${checkpoint.key_id}.json`), JSON.stringify({ organization: org, ...checkpoint }), { flag: "wx" });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
  return true;
}
function readAnchors(org) {
  const dir = anchorDir(org);
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));
}

export async function verifyVault(org) {
  const { rows, checkpoints, records } = await vaultSnapshot(org, false);
  const anchors = readAnchors(org);
  const missing = anchors.filter((a) => !checkpoints.some((c) => String(c.seq) === String(a.seq) && c.head_hash === a.head_hash && c.signature === a.signature));
  // Anchored copies are checked against the chain like any checkpoint.
  const result = verifyChain(rows, records, [...checkpoints, ...missing], publicKeys(), org);
  for (const a of missing) result.problems.push({ seq: a.seq, problem: "checkpoint kept outside the database is missing from it" });
  return { ...result, valid: result.problems.length === 0, anchors: anchors.length, lastCheckpoint: checkpoints.at(-1) ?? null };
}

export async function checkpointVault(org, signedBy) {
  const key = signingKey();
  return organizationTransaction("assessment", org, async (db) => {
    const { rows } = await db.query(
      "SELECT seq::text AS seq, entry_hash FROM evidence_ledger e WHERE organization_id=$1 ORDER BY e.seq DESC LIMIT 1", [org]);
    if (!rows.length) return null;
    const { seq, entry_hash } = rows[0];
    const signature = sign(null, Buffer.from(checkpointMessage(org, seq, entry_hash)), key.privateKey).toString("base64");
    await db.query(
      `INSERT INTO ledger_checkpoints(organization_id,seq,head_hash,signature,key_id,signed_by) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT DO NOTHING`, [org, seq, entry_hash, signature, key.keyId, signedBy]);
    const anchored = writeAnchor(org, { seq, head_hash: entry_hash, signature, key_id: key.keyId, signed_by: signedBy, created_at: new Date().toISOString() });
    return { seq, head: entry_hash, keyId: key.keyId, anchored };
  });
}

export async function exportVault(org) {
  const { rows, checkpoints, records } = await vaultSnapshot(org, true);
  return {
    format: "complyos.evidence-vault/v1",
    organization: org,
    exportedAt: new Date().toISOString(),
    publicKey: signingKey().publicPem,
    publicKeys: publicKeys(),
    entries: rows,
    records: Object.fromEntries(records),
    checkpoints,
  };
}

export async function vaultStatus(org) {
  return verifyVault(org);
}
