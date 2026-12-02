// Jamf Pro: Mac inventory with FileVault state and last check-in, read-only, through the Jamf Pro
// API with an API client (client credentials; role with "Read Computers"). Result: an endpoint
// inventory (connectors/manageengine format) whose laptops count in the encryption check and coverage.
import { format, encryptionState } from "../manageengine/index.mjs";

function base(url) {
  const u = new URL(url);
  const local = ["127.0.0.1", "localhost"].includes(u.hostname);
  if (u.username || u.password || u.search || !(u.protocol === "https:" || (local && u.protocol === "http:"))) throw Error("JAMF_URL must be https://<instance>.jamfcloud.com");
  return u.origin;
}

export async function jamfToken({ url, clientId, clientSecret }, send = fetch) {
  if (!clientId || !clientSecret) throw Error("Configure JAMF_CLIENT_ID and JAMF_CLIENT_SECRET");
  const res = await send(new URL("/api/oauth/token", base(url)), {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: "client_credentials" }).toString(),
    redirect: "error", signal: AbortSignal.timeout(20000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw Error("Jamf refused the API client: HTTP " + res.status);
  return body.access_token;
}

// FileVault state of the boot partition, mapped to the laptop check's states.
export function fileVaultState(c) {
  const p = c?.diskEncryption?.bootPartitionEncryptionDetails?.partitionFileVault2State;
  if (p) return /^ENCRYPTED$/i.test(p) ? "Encrypted" : /ENCRYPTING|DECRYPTING|PENDING/i.test(p) ? "InProgress" : /NOT_ENCRYPTED|UNENCRYPTED|DECRYPTED/i.test(p) ? "Unencrypted" : "Unknown";
  return encryptionState(c?.diskEncryption?.fileVault2Status);
}

export async function collectJamf(settings, send = fetch) {
  const origin = base(settings.url);
  const token = settings.token ?? (await jamfToken(settings, send));
  const devices = [];
  const errors = [];
  for (let page = 0; page < 500; page++) {
    const u = new URL("/api/v1/computers-inventory", origin);
    for (const s of ["GENERAL", "DISK_ENCRYPTION", "OPERATING_SYSTEM"]) u.searchParams.append("section", s);
    u.searchParams.set("page", String(page));
    u.searchParams.set("page-size", "100");
    const res = await send(u, { headers: { Authorization: "Bearer " + token, Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(30000) });
    if (!res.ok) {
      errors.push("Inventory page " + page + " failed with HTTP " + res.status);
      break;
    }
    const body = await res.json();
    for (const c of body.results ?? []) {
      const name = String(c.general?.name ?? "").replace(/[^\w .@()-]/g, "-").slice(0, 128);
      if (!name) continue;
      const last = c.general?.lastContactTime;
      devices.push({ name, os: c.operatingSystem?.name ? `${c.operatingSystem.name} ${c.operatingSystem.version ?? ""}`.trim() : "macOS", owner: null,
        lastSeen: last && Number.isFinite(Date.parse(last)) ? new Date(last).toISOString() : null, encryption: fileVaultState(c) });
    }
    if ((page + 1) * 100 >= Number(body.totalCount ?? 0)) break;
  }
  return { format, system: "jamf", source: settings.source ?? "jamf:" + new URL(origin).hostname, observedAt: new Date().toISOString(),
    coverage: { complete: errors.length === 0, devices: devices.length, encryptionRead: true }, errors, devices };
}
