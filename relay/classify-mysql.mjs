// Usage: MYSQL_URL=aws-sm:complyos/mysql-reader#url MYSQL_SOURCE=mysql:payroll MYSQL_SCHEMAS=payroll,hr \
//        node relay/classify-mysql.mjs [--sample-rows 100] [--names-only] [--upload]
// Values are read and checked here, on the relay; only categories and counts are uploaded.
import { classifyMysql } from "../connectors/mysql/classify.mjs";
import { mysqlQuery } from "../connectors/mysql/connect.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["MYSQL_URL", "RELAY_TOKEN"]);

const args = process.argv.slice(2);
const n = args.includes("--names-only") ? 0 : Number(args[args.indexOf("--sample-rows") + 1] ?? 100) || 100;
const db = await mysqlQuery(process.env.MYSQL_URL, { readOnly: true });
let report;
try {
  report = await classifyMysql(db.query, { source: process.env.MYSQL_SOURCE, schemas: (process.env.MYSQL_SCHEMAS ?? "").split(",").map((s) => s.trim()).filter(Boolean), sampleRows: args.includes("--sample-rows") || args.includes("--names-only") ? n : 100 });
} finally {
  await db.end();
}
if (args.includes("--upload")) {
  const control = new URL(process.env.CONTROL_URL);
  if (control.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(control.hostname)) throw Error("HTTPS required");
  const res = await fetch(new URL("/api/v1/classifications", control), {
    method: "POST", headers: { Authorization: "Bearer " + process.env.RELAY_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(report), signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw Error("Upload failed with HTTP " + res.status);
  console.error("Uploaded", (await res.json()).id);
}
console.log(JSON.stringify(report, null, 2));
