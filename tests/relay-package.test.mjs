import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { relayEnv, relayImage, relayPackage } from "../lib/relay-package.mjs";

const settings = { server: "https://acme.complyos.example", token: "rly_example", engine: "postgres", source: "payroll", host: "10.0.4.12", port: "", database: "payroll", user: "complyos", tls: "verify", activity: "on" };
const list = (tgz) => {
  const dir = mkdtempSync(join(tmpdir(), "relay-test-"));
  writeFileSync(join(dir, "p.tgz"), tgz);
  return { dir, files: execFileSync("tar", ["-tzf", join(dir, "p.tgz")], { encoding: "utf8" }).trim().split("\n") };
};

test("with a published image the package is only compose, relay.env and a README, and pulls the image", async () => {
  const { dir, files } = list(await relayPackage(settings, process.cwd(), { COMPLYOS_RELAY_IMAGE: "ghcr.io/acme/complyos-relay:latest" }));
  assert.deepEqual(files.sort(), ["complyos-relay/README.txt", "complyos-relay/compose.yaml", "complyos-relay/relay.env"]);
  execFileSync("tar", ["-xzf", join(dir, "p.tgz"), "-C", dir]);
  const compose = readFileSync(join(dir, "complyos-relay/compose.yaml"), "utf8");
  assert.match(compose, /image: ghcr\.io\/acme\/complyos-relay:latest/);
  assert.doesNotMatch(compose, /build:/);
  assert.match(compose, /state:\/state/);
  assert.match(readFileSync(join(dir, "complyos-relay/README.txt"), "utf8"), /docker compose pull/);
});

test("without an image the package carries the code and builds it", async () => {
  const { files } = list(await relayPackage(settings, process.cwd(), {}));
  assert.ok(files.includes("complyos-relay/Dockerfile"));
  assert.ok(files.includes("complyos-relay/relay/scheduled.mjs"));
  assert.ok(files.includes("complyos-relay/relay/postgres-reads.mjs"));
});

test("image names are checked, and the activity check is only switched on for PostgreSQL", () => {
  assert.equal(relayImage({}), null);
  assert.equal(relayImage({ COMPLYOS_RELAY_IMAGE: "ghcr.io/acme/complyos-relay@sha256:" + "a".repeat(64) }), "ghcr.io/acme/complyos-relay@sha256:" + "a".repeat(64));
  for (const bad of ["complyos-relay", "ghcr.io/acme/relay:latest; rm -rf /", "GHCR.io/x/y", "ghcr.io/acme/relay:latest\nbuild: ."])
    assert.throws(() => relayImage({ COMPLYOS_RELAY_IMAGE: bad }), /valid image/, bad);
  assert.match(relayEnv(settings), /^ACTIVITY=on$/m);
  assert.match(relayEnv({ ...settings, engine: "mysql" }), /^ACTIVITY=off$/m);
  assert.match(relayEnv({ ...settings, activity: undefined }), /^ACTIVITY=off$/m);
});
