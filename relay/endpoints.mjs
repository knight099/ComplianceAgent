// Usage (on the relay):
//   JAMF_URL=https://acme.jamfcloud.com JAMF_CLIENT_ID=... JAMF_CLIENT_SECRET=vault:secret/jamf#secret node relay/endpoints.mjs jamf [--upload]
//   FALCON_CLOUD=us1|us2|eu1|gov1 FALCON_CLIENT_ID=... FALCON_CLIENT_SECRET=aws-sm:complyos/falcon#secret node relay/endpoints.mjs crowdstrike [--upload]
// Laptop inventory, read-only. Jamf adds FileVault state; CrowdStrike adds sensor presence.
import { collectJamf } from "../connectors/jamf/index.mjs";
import { collectFalcon } from "../connectors/crowdstrike/index.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["JAMF_CLIENT_SECRET", "FALCON_CLIENT_SECRET", "RELAY_TOKEN"]);

const env = process.env;
const [system] = process.argv.slice(2);
const report = system === "jamf"
  ? await collectJamf({ url: env.JAMF_URL, clientId: env.JAMF_CLIENT_ID, clientSecret: env.JAMF_CLIENT_SECRET, source: env.JAMF_SOURCE })
  : system === "crowdstrike"
    ? await collectFalcon({ cloud: env.FALCON_CLOUD, clientId: env.FALCON_CLIENT_ID, clientSecret: env.FALCON_CLIENT_SECRET, source: env.FALCON_SOURCE })
    : null;
if (!report) throw Error("Usage: node relay/endpoints.mjs jamf|crowdstrike [--upload]");
if (process.argv.includes("--upload")) {
  const control = new URL(env.CONTROL_URL);
  if (control.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(control.hostname)) throw Error("HTTPS required");
  const res = await fetch(new URL("/api/v1/endpoint-inventory", control), { method: "POST", headers: { Authorization: "Bearer " + env.RELAY_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(report), signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw Error("Upload failed with HTTP " + res.status);
  console.error("Uploaded", (await res.json()).devices, "laptops");
}
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.devices.some((d) => d.encryption === "Unencrypted" || d.sensor === "stale") ? 2 : report.errors.length ? 3 : 0;
