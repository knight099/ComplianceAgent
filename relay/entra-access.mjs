// Usage: ENTRA_TENANT=contoso.onmicrosoft.com ENTRA_ACCESS_TOKEN=... node relay/entra-access.mjs hr-scope.json [hr.csv scope] [--upload]
import { readHrInput } from "../connectors/hr/input.mjs";
import { auditEntraLeavers } from "../connectors/entra/leavers.mjs";
import { uploadLeaverReport } from "./leaver-upload.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["ENTRA_ACCESS_TOKEN", "RELAY_TOKEN"]);

const args = process.argv.slice(2);
const upload = args.at(-1) === "--upload";
if (upload) args.pop();
const [hr, scopePath] = args;
if (!hr) throw Error("Supply the HR input");
const report = await auditEntraLeavers(await readHrInput(hr, scopePath), {
  token: process.env.ENTRA_ACCESS_TOKEN,
  tenant: process.env.ENTRA_TENANT,
});
if (upload) console.error("Uploaded", await uploadLeaverReport(report));
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.summary.retained ? 2 : report.summary.unknown ? 3 : 0;
