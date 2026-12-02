// Usage: AD_URL=ldaps://dc1.corp.example.com AD_BIND_DN="CN=complyos,OU=Service,DC=corp,DC=example,DC=com" \
//        AD_BIND_PASSWORD=vault:secret/complyos/ad#password AD_BASE_DN="DC=corp,DC=example,DC=com" AD_SOURCE=ad:corp.example.com \
//        node relay/ad-access.mjs <hr input> [hr scope] [--upload]
// A normal domain user can read accounts and group membership; no extra rights are needed.
import { readHrInput } from "../connectors/hr/input.mjs";
import { auditAdLeavers } from "../connectors/ad/index.mjs";
import { adDirectory } from "../connectors/ad/connect.mjs";
import { uploadLeaverReport } from "./leaver-upload.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["AD_BIND_PASSWORD", "RELAY_TOKEN"]);

const args = process.argv.slice(2);
const upload = args.includes("--upload");
const [hr, scopePath] = args.filter((a) => !a.startsWith("--"));
if (!hr) throw Error("Supply the HR input");
const scope = await readHrInput(hr, scopePath);
const dir = await adDirectory(process.env.AD_URL, process.env.AD_BIND_DN, process.env.AD_BIND_PASSWORD);
let report;
try {
  report = await auditAdLeavers(scope, { source: process.env.AD_SOURCE, baseDn: process.env.AD_BASE_DN, attribute: process.env.AD_EMPLOYEE_ATTRIBUTE || "employeeID" }, dir);
} finally {
  await dir.end();
}
if (upload) console.error("Uploaded", await uploadLeaverReport(report));
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.summary.retained ? 2 : report.summary.unknown ? 3 : 0;
