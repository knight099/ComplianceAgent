// Usage: MYSQL_URL=aws-sm:complyos/mysql-reader#url MYSQL_SOURCE=mysql:payroll \
//        node relay/mysql-access.mjs <hr input> /secure/mysql-accounts.json [hr scope] [--upload]
// mysql-accounts.json maps employee IDs to MySQL accounts: {"E1001": "asha@%", "E1002": ["ravi@10.0.%", "ravi@localhost"]}.
// Read-only login needs SELECT on mysql.user and mysql.role_edges (information_schema is visible to it).
import { readFile } from "node:fs/promises";
import { readHrInput } from "../connectors/hr/input.mjs";
import { auditMysqlLeavers } from "../connectors/mysql/index.mjs";
import { mysqlQuery } from "../connectors/mysql/connect.mjs";
import { uploadLeaverReport } from "./leaver-upload.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["MYSQL_URL", "RELAY_TOKEN"]);

const args = process.argv.slice(2);
const upload = args.includes("--upload");
const [hr, mappingPath, scopePath] = args.filter((a) => !a.startsWith("--"));
if (!hr || !mappingPath) throw Error("Supply the HR input and the reviewed employee-to-MySQL-account JSON");
const scope = await readHrInput(hr, scopePath);
const mapping = JSON.parse(await readFile(mappingPath, "utf8"));
const db = await mysqlQuery(process.env.MYSQL_URL, { readOnly: true });
let report;
try {
  report = await auditMysqlLeavers(scope, { source: process.env.MYSQL_SOURCE, mapping }, db.query);
} finally {
  await db.end();
}
if (upload) console.error("Uploaded", await uploadLeaverReport(report));
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.summary.retained ? 2 : report.summary.unknown ? 3 : 0;
