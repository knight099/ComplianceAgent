// Usage: SQLSERVER_URL=aws-sm:complyos/sqlserver-reader#url SQLSERVER_SOURCE=sqlserver:payroll SQLSERVER_DATABASES=Payroll,HR \
//        node relay/classify-sqlserver.mjs [--sample-rows 100] [--names-only] [--upload]
// Values are read and checked here, on the relay; only categories and counts are uploaded.
import { classifySqlServer } from "../connectors/sqlserver/classify.mjs";
import { sqlserverQuery } from "../connectors/sqlserver/connect.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["SQLSERVER_URL", "RELAY_TOKEN"]);

const args = process.argv.slice(2);
const n = args.includes("--names-only") ? 0 : Number(args[args.indexOf("--sample-rows") + 1] ?? 100) || 100;
const db = await sqlserverQuery(process.env.SQLSERVER_URL);
let report;
try {
  report = await classifySqlServer(db.query, { source: process.env.SQLSERVER_SOURCE, databases: (process.env.SQLSERVER_DATABASES ?? "").split(",").map((s) => s.trim()).filter(Boolean), sampleRows: args.includes("--sample-rows") || args.includes("--names-only") ? n : 100 });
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
