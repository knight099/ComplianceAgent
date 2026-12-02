// ManageEngine Endpoint Central (Zoho): laptop inventory, disk encryption (BitLocker on Windows,
// FileVault on macOS) and last agent contact, read-only. Runs on the relay; the result is an
// endpoint inventory uploaded to ComplyOS, where each laptop becomes posture evidence for the
// encryption check and counts in the laptop coverage.
//
// Endpoint Central's API differs between versions and editions, so the paths and field names are
// settings with defaults taken from the 1.4 API; confirm them on the customer's server when
// qualifying the connector.
import { zohoAccessToken } from "../zoho/oauth.mjs";

export const format = "complyos.endpoint-inventory/v1";
export const defaults = {
  computersPath: "/api/1.4/som/computers",
  encryptionPath: "/api/1.4/bitlocker/computers",
  pageLimit: 100,
};

function base(url) {
  const u = new URL(url);
  const local = ["127.0.0.1", "localhost"].includes(u.hostname);
  if (u.username || u.password || u.search || !(u.protocol === "https:" || (local && u.protocol === "http:")))
    throw Error("The Endpoint Central address must be https://<server>[:port] without credentials");
  return u.href.replace(/\/$/, "");
}

// Map Endpoint Central's encryption states onto the states the laptop check uses.
export function encryptionState(v) {
  const s = String(v ?? "").toLowerCase().replace(/[\s_-]+/g, "");
  if (/^(fullyencrypted|encrypted|protectionon|on|enabled|true|1)$/.test(s)) return "Encrypted";
  if (/^(fullydecrypted|decrypted|notencrypted|unencrypted|protectionoff|off|disabled|false|0)$/.test(s)) return "Unencrypted";
  if (/progress|encrypting|decrypting|paused|suspended/.test(s)) return "InProgress";
  return "Unknown";
}

async function pages(url, headers, send, limit) {
  const out = [];
  for (let page = 1; page <= 500; page++) {
    const u = new URL(url);
    u.searchParams.set("page", String(page));
    u.searchParams.set("pagelimit", String(limit));
    const res = await send(u, { headers, redirect: "error", signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw Error(`Endpoint Central returned HTTP ${res.status} for ${new URL(url).pathname}`);
    const body = await res.json();
    const r = body.message_response ?? body;
    const items = r.computers ?? r.bitlocker_computers ?? r.records ?? r.data ?? [];
    out.push(...items);
    const total = Number(r.total ?? r.total_count ?? NaN);
    if (items.length < limit || (Number.isFinite(total) && out.length >= total)) break;
  }
  return out;
}

const pickField = (o, names) => names.map((n) => o?.[n]).find((v) => v !== undefined && v !== null && v !== "");

// settings: { url, apiKey?  (on-premises "Authorization: <key>")  or zoho OAuth fields (cloud),
//             source?, computersPath?, encryptionPath?, pageLimit? }
export async function collectEndpointCentral(settings, send = fetch) {
  const url = base(settings.url);
  const auth = settings.apiKey ? settings.apiKey : "Zoho-oauthtoken " + (await zohoAccessToken(settings, send));
  const headers = { Authorization: auth, Accept: "application/json" };
  const opt = { ...defaults, ...Object.fromEntries(Object.entries(settings).filter(([k]) => k in defaults && settings[k])) };
  const errors = [];
  const computers = await pages(url + opt.computersPath, headers, send, opt.pageLimit);
  let encryption = new Map();
  let encryptionRead = true;
  try {
    for (const e of await pages(url + opt.encryptionPath, headers, send, opt.pageLimit)) {
      const name = pickField(e, ["resource_name", "computer_name", "name"]);
      if (name) encryption.set(String(name).toLowerCase(), pickField(e, ["encryption_status", "protection_status", "bitlocker_status", "filevault_status", "status"]));
    }
  } catch (e) {
    encryptionRead = false;
    errors.push("Encryption status could not be read: " + e.message);
  }
  const devices = computers.map((c) => {
    const name = String(pickField(c, ["resource_name", "computer_name", "name"]) ?? "");
    const last = pickField(c, ["agent_last_contact_time", "last_contact_time", "last_scan_time", "last_sync_time"]);
    const lastSeen = last === undefined ? null : new Date(/^\d+$/.test(String(last)) ? Number(last) : String(last)).toISOString();
    const raw = encryption.get(name.toLowerCase()) ?? pickField(c, ["encryption_status", "bitlocker_status", "filevault_status"]);
    return {
      name,
      os: pickField(c, ["os_name", "os"]) ?? null,
      owner: pickField(c, ["owner_email_id", "owner_name", "user_name"]) ?? null,
      lastSeen,
      encryption: encryptionRead || raw !== undefined ? encryptionState(raw) : "Unknown",
    };
  }).filter((d) => d.name);
  return {
    format, system: "manageengine", source: settings.source ?? "manageengine:" + new URL(url).hostname, observedAt: new Date().toISOString(),
    coverage: { complete: errors.length === 0, devices: devices.length, encryptionRead }, errors, devices,
  };
}

export function validateInventory(r) {
  const fail = (m) => { throw Error("Invalid endpoint inventory: " + m); };
  if (r?.format !== format || !["manageengine", "intune", "jamf", "crowdstrike"].includes(r.system)) fail("format");
  if (typeof r.source !== "string" || !r.source || r.source.length > 200) fail("source");
  if (!Number.isFinite(Date.parse(r.observedAt))) fail("observedAt");
  if (!Array.isArray(r.devices) || r.devices.length > 100000 || !Array.isArray(r.errors)) fail("devices");
  for (const d of r.devices) {
    if (typeof d.name !== "string" || !/^[\w .@()-]{1,128}$/.test(d.name)) fail("device name");
    if (!["Encrypted", "Unencrypted", "InProgress", "Unknown"].includes(d.encryption)) fail("encryption");
    if (d.lastSeen !== null && !Number.isFinite(Date.parse(d.lastSeen))) fail("lastSeen");
    if (d.sensor !== undefined && !["reporting", "stale"].includes(d.sensor)) fail("sensor");
  }
  return r;
}
