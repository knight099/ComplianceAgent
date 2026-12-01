import test from "node:test";
import assert from "node:assert/strict";
import { collectJamf, fileVaultState } from "../connectors/jamf/index.mjs";
import { collectFalcon } from "../connectors/crowdstrike/index.mjs";
import { validateInventory } from "../connectors/manageengine/index.mjs";

const json = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });

test("Jamf Pro: FileVault state and last check-in across pages, API client token", async () => {
  const computers = Array.from({ length: 130 }, (_, i) => ({
    general: { name: "MBP-" + i, lastContactTime: "2026-11-30T10:00:00Z" },
    operatingSystem: { name: "macOS", version: "15.1" },
    diskEncryption: { bootPartitionEncryptionDetails: { partitionFileVault2State: ["ENCRYPTED", "NOT_ENCRYPTED", "ENCRYPTING", "UNKNOWN"][i % 4] } },
    userAndLocation: { email: "person" + i + "@acme.com", realname: "Person " + i },
  }));
  const calls = [];
  const send = async (url, init = {}) => {
    calls.push(url.pathname + url.search);
    if (url.pathname === "/api/oauth/token") return new URLSearchParams(init.body).get("client_secret") === "S" ? json({ access_token: "T" }) : json({}, 401);
    assert.equal(init.headers.Authorization, "Bearer T");
    const page = Number(url.searchParams.get("page"));
    assert.ok(!url.searchParams.getAll("section").includes("USER_AND_LOCATION"), "owner data is not requested");
    return json({ totalCount: computers.length, results: computers.slice(page * 100, page * 100 + 100).map(({ userAndLocation, ...c }) => c) });
  };
  const r = validateInventory(await collectJamf({ url: "https://acme.jamfcloud.com", clientId: "C", clientSecret: "S" }, send));
  assert.equal(r.devices.length, 130);
  assert.deepEqual(r.devices.slice(0, 4).map((d) => d.encryption), ["Encrypted", "Unencrypted", "InProgress", "Unknown"]);
  assert.equal(r.devices[0].os, "macOS 15.1");
  assert.ok(!JSON.stringify(r).includes("@acme.com"));
  await assert.rejects(collectJamf({ url: "https://acme.jamfcloud.com", clientId: "C", clientSecret: "bad" }, send), /refused/);
  assert.equal(fileVaultState({ diskEncryption: { fileVault2Status: "Encrypted" } }), "Encrypted");
});

test("CrowdStrike Falcon: workstations with sensor freshness; encryption stays unknown", async () => {
  const hosts = Array.from({ length: 7 }, (_, i) => ({ device_id: "d" + i, hostname: "LT-" + i, platform_name: "Windows", os_version: "Windows 11",
    last_seen: new Date(Date.now() - (i === 6 ? 30 : 1) * 864e5).toISOString() }));
  const send = async (url, init = {}) => {
    if (url.pathname === "/oauth2/token") return json({ access_token: "F" });
    if (url.pathname === "/devices/queries/devices-scroll/v1") {
      assert.equal(url.searchParams.get("filter"), "product_type_desc:'Workstation'");
      const off = url.searchParams.get("offset");
      return off ? json({ resources: hosts.slice(4).map((h) => h.device_id), meta: { pagination: { offset: "" } } })
        : json({ resources: hosts.slice(0, 4).map((h) => h.device_id), meta: { pagination: { offset: "next" } } });
    }
    if (url.pathname === "/devices/entities/devices/v2") return json({ resources: hosts.filter((h) => JSON.parse(init.body).ids.includes(h.device_id)) });
    return json({}, 404);
  };
  const r = validateInventory(await collectFalcon({ cloud: "eu1", clientId: "C", clientSecret: "S" }, send, { FALCON_URL: "http://127.0.0.1:1" }));
  assert.equal(r.devices.length, 7);
  assert.ok(r.devices.every((d) => d.encryption === "Unknown"));
  assert.deepEqual(r.devices.map((d) => d.sensor), ["reporting", "reporting", "reporting", "reporting", "reporting", "reporting", "stale"]);
  assert.equal(r.source, "crowdstrike:eu1");
});
