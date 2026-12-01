// CrowdStrike Falcon: which laptops have the sensor and when it last reported, read-only (API
// client with Hosts: Read). Falcon does not report disk encryption here, so this is its own signal
// (edr-sensor): it never overrides encryption evidence, and its laptops count in the coverage.
import { format } from "../manageengine/index.mjs";

const CLOUDS = { us1: "https://api.crowdstrike.com", us2: "https://api.us-2.crowdstrike.com", eu1: "https://api.eu-1.crowdstrike.com", gov1: "https://api.laggar.gcw.crowdstrike.com" };

export function falconBase(cloud, env = process.env) {
  if (env.FALCON_URL) {
    const u = new URL(env.FALCON_URL);
    if (!(u.protocol === "https:" || (["127.0.0.1", "localhost"].includes(u.hostname) && u.protocol === "http:"))) throw Error("FALCON_URL must use https");
    return u.origin;
  }
  const b = CLOUDS[cloud ?? "us1"];
  if (!b) throw Error("FALCON_CLOUD must be one of " + Object.keys(CLOUDS).join(", "));
  return b;
}

export async function collectFalcon({ cloud, clientId, clientSecret, source, staleDays = 7 }, send = fetch, env = process.env) {
  const origin = falconBase(cloud, env);
  if (!clientId || !clientSecret) throw Error("Configure FALCON_CLIENT_ID and FALCON_CLIENT_SECRET");
  const t = await send(new URL("/oauth2/token", origin), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret }).toString(), redirect: "error", signal: AbortSignal.timeout(20000) });
  const tok = await t.json().catch(() => ({}));
  if (!t.ok || !tok.access_token) throw Error("CrowdStrike refused the API client: HTTP " + t.status);
  const headers = { Authorization: "Bearer " + tok.access_token, Accept: "application/json" };
  const ids = [];
  const errors = [];
  let offset = "";
  for (let i = 0; i < 200; i++) {
    const u = new URL("/devices/queries/devices-scroll/v1", origin);
    u.searchParams.set("limit", "5000");
    u.searchParams.set("filter", "product_type_desc:'Workstation'");
    if (offset) u.searchParams.set("offset", offset);
    const res = await send(u, { headers, redirect: "error", signal: AbortSignal.timeout(30000) });
    if (!res.ok) {
      errors.push("Host list failed with HTTP " + res.status);
      break;
    }
    const body = await res.json();
    ids.push(...(body.resources ?? []));
    offset = body.meta?.pagination?.offset ?? "";
    if (!offset || !(body.resources ?? []).length) break;
  }
  const devices = [];
  for (let i = 0; i < ids.length; i += 100) {
    const res = await send(new URL("/devices/entities/devices/v2", origin), { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ ids: ids.slice(i, i + 100) }), redirect: "error", signal: AbortSignal.timeout(30000) });
    if (!res.ok) {
      errors.push("Host details failed with HTTP " + res.status);
      continue;
    }
    for (const d of (await res.json()).resources ?? []) {
      const name = String(d.hostname ?? "").replace(/[^\w .@()-]/g, "-").slice(0, 128);
      if (!name) continue;
      const last = d.last_seen && Number.isFinite(Date.parse(d.last_seen)) ? new Date(d.last_seen).toISOString() : null;
      devices.push({ name, os: [d.platform_name, d.os_version].filter(Boolean).join(" ") || null, owner: null, lastSeen: last,
        encryption: "Unknown", sensor: last && Date.now() - Date.parse(last) < staleDays * 864e5 ? "reporting" : "stale" });
    }
  }
  return { format, system: "crowdstrike", source: source ?? "crowdstrike:" + (cloud ?? "us1"), observedAt: new Date().toISOString(),
    coverage: { complete: errors.length === 0, devices: devices.length, encryptionRead: false }, errors, devices };
}
