// Offline verification of an evidence vault export.
// Usage: node scripts/verify-vault.mjs vault-export.json [trusted-public-key.pem ...]
// Without trusted keys, the keys inside the export are used; pass the key(s) you received out of
// band from the organization for a meaningful check. After a key rotation, pass each key.
import { readFileSync } from "node:fs";
import { verifyChain } from "../lib/vault-verify.mjs";

import { createHash, createPublicKey } from "node:crypto";
const [file, ...keyFiles] = process.argv.slice(2);
if (!file) throw Error("Usage: verify-vault.mjs vault-export.json [public-key.pem]");
const vault = JSON.parse(readFileSync(file, "utf8"));
const idOf = (pem) => createHash("sha256").update(createPublicKey(pem).export({ type: "spki", format: "der" })).digest("hex").slice(0, 16);
const key = keyFiles.length
  ? Object.fromEntries(keyFiles.map((f) => readFileSync(f, "utf8")).map((pem) => [idOf(pem), pem]))
  : vault.publicKeys ?? vault.publicKey;
const records = new Map(Object.entries(vault.records));
const r = verifyChain(vault.entries, records, vault.checkpoints, key, vault.organization);
console.log(`${vault.organization}: ${r.entries} entries, ${r.checkpoints.filter((c) => c.valid).length}/${r.checkpoints.length} valid checkpoints, ${r.valid ? "INTACT" : "TAMPERED"}`);
for (const p of r.problems.slice(0, 20)) console.log(`  entry ${p.seq}: ${p.problem}${p.table ? " (" + p.table + " " + p.key + ")" : ""}`);
process.exitCode = r.valid ? 0 : 1;
