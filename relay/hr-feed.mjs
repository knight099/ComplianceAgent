// Usage: node relay/hr-feed.mjs workday|darwinbox|zoho-people <source> > hr.json
// Writes the HR feed (employee ID, status, role only) for the leaver checks. Every relay command
// also accepts "<system> <scope.json>" in place of an HR export to read the HR system directly.
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["WORKDAY_PASSWORD", "WORKDAY_TOKEN", "DARWINBOX_API_KEY", "DARWINBOX_DATASET_KEY", "DARWINBOX_PASSWORD", "ZOHO_ACCESS_TOKEN", "ZOHO_REFRESH_TOKEN", "ZOHO_CLIENT_SECRET"]);

const [system, source] = process.argv.slice(2);
if (!source) throw Error("Usage: node relay/hr-feed.mjs workday|darwinbox|zoho-people <source>");
let feed;
if (system === "workday") {
  const m = await import("../connectors/hr/workday.mjs");
  feed = await m.collectWorkday(m.workdaySettings());
} else if (system === "darwinbox") {
  const m = await import("../connectors/hr/darwinbox.mjs");
  feed = await m.collectDarwinbox(m.darwinboxSettings());
} else if (system === "zoho-people") {
  const m = await import("../connectors/zoho-people/index.mjs");
  feed = await m.collectZohoPeople({ ...m.zohoPeopleSettings(), source });
} else throw Error("Unknown HR system " + system);
console.error(`${feed.employees.length} employees, ${feed.employees.filter((e) => e.status === "terminated").length} leavers`);
console.log(JSON.stringify({ source, ...feed }, null, 2));
