// Usage: SOURCE_DATABASE_URL=... node relay/classify-postgres.mjs <source name> [--schemas public,hr] [--sample 100|0] [--seed N] [--upload]
//   --seed repeats an earlier sample exactly (the seed is recorded in each report).
// Reads the catalog and (with sampling) a few values per column in a read-only transaction.
import pg from "pg";
import { classifyPostgres } from "../connectors/postgres/classify.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["SOURCE_DATABASE_URL", "RELAY_TOKEN"]);

const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const source = args[0];
if (!source || source.startsWith("--")) throw Error("Give the source name, for example payroll-primary");
if (!process.env.SOURCE_DATABASE_URL) throw Error("Configure SOURCE_DATABASE_URL");
const pool = new pg.Pool({ connectionString: process.env.SOURCE_DATABASE_URL, max: 1, statement_timeout: 15000, options: "-c default_transaction_read_only=on" });
try {
  const report = await classifyPostgres((sql, p) => pool.query(sql, p), {
    source, schemas: flag("--schemas", "public").split(","), sampleRows: Number(flag("--sample", "100")), ...(flag("--seed", "") ? { seed: Number(flag("--seed", "")) } : {}),
  });
  if (args.includes("--upload")) {
    const control = new URL(process.env.CONTROL_URL);
    if (control.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(control.hostname)) throw Error("HTTPS required");
    const res = await fetch(new URL("/api/v1/classifications", control), {
      method: "POST", headers: { Authorization: "Bearer " + process.env.RELAY_TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify(report), signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw Error("Upload failed with HTTP " + res.status);
    console.error("Uploaded", (await res.json()).id);
  }
  console.log(JSON.stringify(report, null, 2));
} finally {
  await pool.end();
}
