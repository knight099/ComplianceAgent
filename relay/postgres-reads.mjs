// Usage: SOURCE_DATABASE_URL=... CONTROL_URL=... RELAY_TOKEN=... node relay/postgres-reads.mjs <source name> [--state reads-state.json] [--upload]
// Reports which database logins read how many rows from which tables since the previous run, from
// pg_stat_statements. Totals are kept in the state file between runs; the first run only records them.
import { readFile, writeFile } from "node:fs/promises";
import pg from "pg";
import { collectPostgresReads } from "../connectors/activity/postgres-reads.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
await resolveEnvSecrets(["SOURCE_DATABASE_URL", "RELAY_TOKEN"]);

const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const source = args[0];
if (!source || source.startsWith("--")) throw Error("Give the source name, for example payroll-primary");
if (!process.env.SOURCE_DATABASE_URL) throw Error("Configure SOURCE_DATABASE_URL");
const stateFile = flag("--state", "reads-state.json");
const previous = JSON.parse(await readFile(stateFile, "utf8").catch(() => "{}"));
const pool = new pg.Pool({ connectionString: process.env.SOURCE_DATABASE_URL, max: 1, statement_timeout: 15000, options: "-c default_transaction_read_only=on" });
try {
  const { report, totals } = await collectPostgresReads((sql, p) => pool.query(sql, p), { source, previous, schemas: flag("--schemas", "public").split(",") });
  if (!previous.__at) report.reads = [];
  if (args.includes("--upload")) {
    const control = new URL(process.env.CONTROL_URL);
    if (control.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(control.hostname)) throw Error("HTTPS required");
    const res = await fetch(new URL("/api/v1/activity", control), {
      method: "POST", headers: { Authorization: "Bearer " + process.env.RELAY_TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify(report), signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw Error("Upload failed with HTTP " + res.status);
    console.error("Uploaded", (await res.json()).id);
  }
  // Save the totals only after a successful upload, so a failed upload is counted again next time.
  if (!report.errors.length) await writeFile(stateFile, JSON.stringify(totals));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await pool.end();
}
