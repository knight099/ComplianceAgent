// Usage: SQLSERVER_URL=aws-sm:complyos/sqlserver-reader#url SQLSERVER_SOURCE=sqlserver:payroll \
//        node relay/sqlserver-access.mjs <hr input> /secure/sqlserver-logins.json [hr scope] [--upload]
// sqlserver-logins.json maps employee IDs to logins: {"E1001": "asha", "E1002": "CONTOSO\\ravi"}.
// The read-only login needs VIEW ANY DEFINITION and CONNECT ANY DATABASE.
import { readFile } from "node:fs/promises";
import { readHrInput } from "../connectors/hr/input.mjs";
import { auditSqlServerLeavers } from "../connectors/sqlserver/index.mjs";
import { sqlserverQuery } from "../connectors/sqlserver/connect.mjs";
import { uploadLeaverReport } from "./leaver-upload.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["SQLSERVER_URL", "RELAY_TOKEN"]);

const args = process.argv.slice(2);
const upload = args.includes("--upload");
const [hr, mappingPath, scopePath] = args.filter((a) => !a.startsWith("--"));
if (!hr || !mappingPath) throw Error("Supply the HR input and the reviewed employee-to-login JSON");
const scope = await readHrInput(hr, scopePath);
const mapping = JSON.parse(await readFile(mappingPath, "utf8"));
const db = await sqlserverQuery(process.env.SQLSERVER_URL);
let report;
try {
  report = await auditSqlServerLeavers(scope, { source: process.env.SQLSERVER_SOURCE, mapping }, db.query);
} finally {
  await db.end();
}
if (upload) console.error("Uploaded", await uploadLeaverReport(report));
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.summary.retained ? 2 : report.summary.unknown ? 3 : 0;
