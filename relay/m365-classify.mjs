// Usage: M365_TENANT=contoso.onmicrosoft.com M365_ACCESS_TOKEN=... node relay/m365-classify.mjs [--files 50] [--onedrive] [--upload]
// Samples files in every SharePoint (and optionally OneDrive) library and reports which kinds of data each holds.
import { classifyLibraries } from "../connectors/m365/index.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["M365_ACCESS_TOKEN", "RELAY_TOKEN"]);

const args = process.argv.slice(2);
const i = args.indexOf("--files");
const report = await classifyLibraries({
  token: process.env.M365_ACCESS_TOKEN, tenant: process.env.M365_TENANT,
  filesPerLibrary: i >= 0 ? Number(args[i + 1]) : 50, includeOneDrive: args.includes("--onedrive"),
});
if (args.includes("--upload")) {
  const control = new URL(process.env.CONTROL_URL);
  if (control.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(control.hostname)) throw Error("HTTPS required");
  const res = await fetch(new URL("/api/v1/classifications", control), {
    method: "POST", headers: { Authorization: "Bearer " + process.env.RELAY_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(report), signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw Error("Upload failed with HTTP " + res.status);
  console.error("Uploaded", (await res.json()).id);
}
console.log(JSON.stringify(report, null, 2));
