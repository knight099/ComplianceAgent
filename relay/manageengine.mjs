// Usage (on the relay, inside the customer network):
//   ME_URL=https://endpointcentral.example.com:8383 ME_API_KEY=vault:secret/me#key node relay/manageengine.mjs [--upload]
//   Cloud: ME_URL=https://endpointcentral.manageengine.in ME_ZOHO_REFRESH_TOKEN=aws-sm:me#refresh \
//          ME_ZOHO_CLIENT_ID=... ME_ZOHO_CLIENT_SECRET=aws-sm:me#secret ME_ZOHO_ACCOUNTS_URL=https://accounts.zoho.in
// Reads laptop inventory, disk encryption and last contact; read-only. Exit 2 when a laptop is unencrypted.
import { collectEndpointCentral } from "../connectors/manageengine/index.mjs";
import { zohoSettings } from "../connectors/zoho/oauth.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["ME_API_KEY", "ME_ZOHO_ACCESS_TOKEN", "ME_ZOHO_REFRESH_TOKEN", "ME_ZOHO_CLIENT_SECRET", "RELAY_TOKEN"]);

const env = process.env;
const report = await collectEndpointCentral({
  url: env.ME_URL, apiKey: env.ME_API_KEY, source: env.ME_SOURCE,
  computersPath: env.ME_COMPUTERS_PATH, encryptionPath: env.ME_ENCRYPTION_PATH,
  ...(env.ME_API_KEY ? {} : zohoSettings(env, "ME_ZOHO")),
});
if (process.argv.includes("--upload")) {
  const control = new URL(env.CONTROL_URL);
  if (control.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(control.hostname)) throw Error("HTTPS required");
  const res = await fetch(new URL("/api/v1/endpoint-inventory", control), {
    method: "POST",
    headers: { Authorization: "Bearer " + env.RELAY_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(report),
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) throw Error("Upload failed with HTTP " + res.status);
  console.error("Uploaded", (await res.json()).devices, "laptops");
}
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.devices.some((d) => d.encryption === "Unencrypted") ? 2 : report.errors.length ? 3 : 0;
