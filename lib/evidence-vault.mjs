// Evidence vault: verify the per-organization hash chain, seal it with signed checkpoints,
// and export it for auditors. The chain itself is written by database triggers (migration 032).
import { sign } from "node:crypto";
import { checkpointMessage, entryHash, sha, verifyChain } from "./vault-verify.mjs";
import { organizationTransaction } from "./store.mjs";
import { signingKey } from "./report-signing.mjs";

const keyColumn = (table) => (table === "incident_activity" ? "event_id" : "id");
const scopeOf = (table) => (table === "collected_evidence" ? "evidence" : "assessment");
export { entryHash, checkpointMessage, verifyChain };

async function ledger(org) {
  return organizationTransaction("assessment", org, async (db) => {
    const { rows } = await db.query(
      `SELECT seq::text AS seq, source_table, source_key, operation, payload_sha256, snapshot::text AS snapshot, prev_hash, entry_hash, recorded_at
       FROM evidence_ledger e WHERE organization_id=$1 ORDER BY e.seq`, [org]);
    const { rows: checkpoints } = await db.query(
      "SELECT seq::text AS seq, head_hash, signature, key_id, signed_by, created_at FROM ledger_checkpoints c WHERE organization_id=$1 ORDER BY c.seq, c.created_at",
      [org]);
    return { rows, checkpoints };
  });
}

// Current content of every referenced record, rendered exactly as the trigger hashed it.
async function currentRecords(org, tables, withText) {
  const out = new Map();
  for (const table of tables) {
    const rows = await organizationTransaction(scopeOf(table), org, async (db) => {
      await db.query("SET LOCAL timezone = 'UTC'");
      const r = await db.query(
        `SELECT ${keyColumn(table)}::text AS k, to_jsonb(x)::text AS t FROM ${table} x WHERE organization_id=$1`, [org]);
      return r.rows;
    });
    for (const { k, t } of rows) out.set(table + "\u0000" + k, withText ? t : sha(t));
  }
  return out;
}

export async function verifyVault(org) {
  const { rows, checkpoints } = await ledger(org);
  const tables = [...new Set(rows.filter((r) => r.snapshot === null).map((r) => r.source_table))];
  const records = await currentRecords(org, tables, false);
  return verifyChain(rows, records, checkpoints, signingKey().publicPem, org);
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
    return { seq, head: entry_hash, keyId: key.keyId };
  });
}

export async function exportVault(org) {
  const { rows, checkpoints } = await ledger(org);
  const tables = [...new Set(rows.filter((r) => r.snapshot === null).map((r) => r.source_table))];
  const records = await currentRecords(org, tables, true);
  return {
    format: "complyos.evidence-vault/v1",
    organization: org,
    exportedAt: new Date().toISOString(),
    publicKey: signingKey().publicPem,
    entries: rows,
    records: Object.fromEntries(records),
    checkpoints,
  };
}

export async function vaultStatus(org) {
  const result = await verifyVault(org);
  const { checkpoints } = await ledger(org);
  return { ...result, lastCheckpoint: checkpoints.at(-1) ?? null };
}
