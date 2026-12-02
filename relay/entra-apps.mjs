// Usage: ENTRA_TENANT=contoso.onmicrosoft.com ENTRA_TENANT_ID=<tenant guid> ENTRA_ACCESS_TOKEN=azure-kv:<vault>/complyos-entra-reader \
//        node relay/entra-apps.mjs [--upload]
// Lists every app with OAuth access to the tenant and grades its scopes. Needs Application.Read.All
// (and Directory.Read.All for consent grants). Exit 2 when a high-risk app is found.
import { inventoryOAuthApps } from "../connectors/entra/oauth-apps.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["ENTRA_ACCESS_TOKEN", "RELAY_TOKEN"]);

const report = await inventoryOAuthApps({ token: process.env.ENTRA_ACCESS_TOKEN, tenant: process.env.ENTRA_TENANT, tenantId: process.env.ENTRA_TENANT_ID });
if (process.argv.includes("--upload")) {
  const control = new URL(process.env.CONTROL_URL);
  if (control.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(control.hostname)) throw Error("HTTPS required");
  const res = await fetch(new URL("/api/v1/oauth-apps", control), {
    method: "POST",
    headers: { Authorization: "Bearer " + process.env.RELAY_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(report),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw Error("Upload failed with HTTP " + res.status);
  console.error("Uploaded", (await res.json()).id);
}
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.summary.high ? 2 : report.errors.length ? 3 : 0;
