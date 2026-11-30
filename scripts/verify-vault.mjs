// Offline verification of an evidence vault export.
// Usage: node scripts/verify-vault.mjs vault-export.json [trusted-public-key.pem]
// Without a trusted key, the key inside the export is used; pass the key you received out of
// band from the organization for a meaningful check.
import { readFileSync } from "node:fs";
import { verifyChain } from "../lib/vault-verify.mjs";

const [file, keyFile] = process.argv.slice(2);
if (!file) throw Error("Usage: verify-vault.mjs vault-export.json [public-key.pem]");
const vault = JSON.parse(readFileSync(file, "utf8"));
const key = keyFile ? readFileSync(keyFile, "utf8") : vault.publicKey;
const records = new Map(Object.entries(vault.records));
const r = verifyChain(vault.entries, records, vault.checkpoints, key, vault.organization);
console.log(`${vault.organization}: ${r.entries} entries, ${r.checkpoints.filter((c) => c.valid).length}/${r.checkpoints.length} valid checkpoints, ${r.valid ? "INTACT" : "TAMPERED"}`);
for (const p of r.problems.slice(0, 20)) console.log(`  entry ${p.seq}: ${p.problem}${p.table ? " (" + p.table + " " + p.key + ")" : ""}`);
process.exitCode = r.valid ? 0 : 1;
