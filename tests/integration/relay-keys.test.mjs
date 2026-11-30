import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { database, migrate } from "../../lib/store.mjs";
import { createEnrollmentToken, enrollRelay, signingPayload } from "../../lib/relay-keys.mjs";
import { authenticate } from "../../lib/auth.mjs";
import { revokeIdentity } from "../../lib/admin.mjs";

test("key-enrolled relays: signed requests, replay and clock protection, revocation", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  const pool = database();
  t.after(() => pool.end());
  await migrate();
  await pool.query("INSERT INTO organizations VALUES ('key-org') ON CONFLICT DO NOTHING");
  const admin = { name: "alice", organization_id: "key-org", role: "admin" };
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ type: "spki", format: "der" }).subarray(12).toString("base64");

  const { token } = await createEnrollmentToken(admin, { name: "go-relay-1", source: "github:acme", executor: false });
  const enrolled = await enrollRelay({ token, publicKey: raw, hostname: "relay-host" });
  assert.equal(enrolled.source, "github:acme");
  await assert.rejects(enrollRelay({ token, publicKey: raw }), /used or expired/, "tokens are single use");

  const signed = ({ method = "POST", path = "/api/v1/leaver-access", body = '{"a":1}', ts = Math.floor(Date.now() / 1000), nonce = randomBytes(18).toString("base64url"), key = privateKey } = {}) => {
    const payload = signingPayload(method, path, String(ts), nonce, createHash("sha256").update(body ?? "").digest("hex"));
    return new Request("https://complyos.test" + path, { method, body: method === "GET" ? undefined : body, headers: {
      "x-complyos-key": enrolled.keyId, "x-complyos-timestamp": String(ts), "x-complyos-nonce": nonce,
      "x-complyos-signature": sign(null, Buffer.from(payload), key).toString("base64") } });
  };
  const relay = await authenticate(signed(), "relay");
  assert.deepEqual([relay.name, relay.source, relay.organization_id, relay.via], ["go-relay-1", "github:acme", "key-org", "relay-key"]);
  const req = signed();
  assert.ok(await authenticate(req, "relay"));
  assert.equal(await authenticate(req, "relay"), null, "a replayed request (same nonce) is refused");
  assert.equal(await authenticate(signed({ ts: Math.floor(Date.now() / 1000) - 600 }), "relay"), null, "a request older than 5 minutes is refused");
  assert.equal(await authenticate(signed({ key: generateKeyPairSync("ed25519").privateKey }), "relay"), null, "a wrong key is refused");
  const tampered = signed();
  const altered = new Request(tampered.url, { method: "POST", body: '{"a":2}', headers: tampered.headers });
  assert.equal(await authenticate(altered, "relay"), null, "a changed body is refused");
  // A forged request does not use up the nonce: the genuine request with that nonce still works.
  const nonce = randomBytes(18).toString("base64url");
  assert.equal(await authenticate(signed({ nonce, key: generateKeyPairSync("ed25519").privateKey }), "relay"), null);
  assert.ok(await authenticate(signed({ nonce }), "relay"), "a bad signature leaves no replay state behind");
  const big = "x".repeat(16 * 1024 * 1024 + 1);
  assert.equal(await authenticate(signed({ body: big }), "relay"), null, "bodies over 16 MB are refused before hashing");
  const { rows } = await pool.query("SELECT action, target FROM admin_events WHERE organization_id='key-org'");
  assert.deepEqual(rows.map((r) => r.action), ["enroll_relay"]);

  await revokeIdentity(admin, { kind: "relay", name: "go-relay-1" });
  assert.equal(await authenticate(signed(), "relay"), null, "revocation applies at once");
});
