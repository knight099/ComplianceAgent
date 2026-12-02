// Usage: ZOHO_REFRESH_TOKEN=aws-sm:zoho#refresh ZOHO_CLIENT_ID=... ZOHO_CLIENT_SECRET=vault:secret/zoho#secret \
//        ZOHO_ACCOUNTS_URL=https://accounts.zoho.in ZOHO_PEOPLE_URL=https://people.zoho.in \
//        node relay/zoho-people.mjs <source> > hr.json
// Writes the HR feed (employee ID, status, designation only) for the leaver checks. Every relay
// command also accepts "zoho-people <scope.json>" in place of an HR export to read Zoho directly.
import { collectZohoPeople, zohoPeopleSettings } from "../connectors/zoho-people/index.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["ZOHO_ACCESS_TOKEN", "ZOHO_REFRESH_TOKEN", "ZOHO_CLIENT_SECRET"]);

const source = process.argv[2];
if (!source) throw Error("Usage: node relay/zoho-people.mjs <source>");
const feed = await collectZohoPeople({ ...zohoPeopleSettings(), source });
console.error(`${feed.employees.length} employees, ${feed.employees.filter((e) => e.status === "terminated").length} leavers`);
console.log(JSON.stringify(feed, null, 2));
