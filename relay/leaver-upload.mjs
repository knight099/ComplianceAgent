// Sends a leaver access report to the control plane with the relay credential.
export async function uploadLeaverReport(report, env = process.env) {
  const endpoint = new URL(env.CONTROL_URL);
  const local = ["localhost", "127.0.0.1"].includes(endpoint.hostname);
  if (endpoint.protocol !== "https:" && !(local && endpoint.protocol === "http:")) throw Error("HTTPS required");
  if (!env.RELAY_TOKEN) throw Error("Configure RELAY_TOKEN");
  const response = await fetch(new URL("/api/v1/leaver-access", endpoint), {
    method: "POST",
    headers: { Authorization: "Bearer " + env.RELAY_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(report),
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw Error("Upload failed with HTTP " + response.status);
  return (await response.json()).id;
}
