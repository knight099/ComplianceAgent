// Usage: OKTA_ORG_URL=https://acme.okta.com OKTA_API_TOKEN=aws-sm:complyos/okta-reader#token \
//        node relay/okta-access.mjs <hr input> [hr scope] [--upload]
// Leavers are matched by profile.employeeNumber (OKTA_EMPLOYEE_ATTRIBUTE to change it).
import { readHrInput } from "../connectors/hr/input.mjs";
import { auditOktaLeavers } from "../connectors/okta/index.mjs";
import { uploadLeaverReport } from "./leaver-upload.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["OKTA_API_TOKEN", "RELAY_TOKEN"]);

const args = process.argv.slice(2);
const upload = args.includes("--upload");
const [hr, scopePath] = args.filter((a) => !a.startsWith("--"));
if (!hr) throw Error("Supply the HR input");
const report = await auditOktaLeavers(await readHrInput(hr, scopePath), {
  url: process.env.OKTA_ORG_URL, token: process.env.OKTA_API_TOKEN, attribute: process.env.OKTA_EMPLOYEE_ATTRIBUTE || "employeeNumber",
});
if (upload) console.error("Uploaded", await uploadLeaverReport(report));
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.summary.retained ? 2 : report.summary.unknown ? 3 : 0;
