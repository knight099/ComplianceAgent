import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyDeviceUpload } from "../lib/evidence.mjs";

// Fake macOS tools so the collector can be tested on any system.
function fakeMac(fdesetup, dscl) {
  const bin = mkdtempSync(join(tmpdir(), "fakemac-"));
  writeFileSync(join(bin, "fdesetup"), `#!/bin/sh\n${fdesetup}\n`);
  writeFileSync(join(bin, "dscl"), `#!/bin/sh\n${dscl}\n`);
  chmodSync(join(bin, "fdesetup"), 0o755);
  chmodSync(join(bin, "dscl"), 0o755);
  return bin;
}
function collect(bin) {
  const dir = mkdtempSync(join(tmpdir(), "mac-"));
  const key = "ef".repeat(32);
  writeFileSync(join(dir, "device.json"), JSON.stringify({ device: "MAC-7", key, owner: "EMP104" }));
  execFileSync("python3", ["collectors/macos.py", join(dir, "device.json"), join(dir, "out.bundle")], { env: { ...process.env, PATH: bin + ":" + process.env.PATH } });
  const bundle = JSON.parse(readFileSync(join(dir, "out.bundle"), "utf8"));
  return verifyDeviceUpload(bundle, { "MAC-7": { key, organization: "acme" } }).observation;
}

test("macOS posture: FileVault states and admin members, signed with the device key", () => {
  const on = collect(fakeMac('echo "FileVault is On."', 'echo "GroupMembership: root jordan admin2 jordan"'));
  assert.equal(on.collector, "macos-posture/1");
  assert.equal(on.owner, "EMP104");
  assert.deepEqual(on.facts, [
    { group: "Local administrators", members: ["admin2", "jordan", "root"], status: "Observed" },
    { signal: "filevault", protection: "Protected" },
  ]);
  assert.equal(collect(fakeMac('echo "FileVault is Off."', 'echo "GroupMembership: root"')).facts[1].protection, "Unencrypted");
  assert.equal(collect(fakeMac('printf "FileVault is On.\\nEncryption in progress: Percent completed = 40"', 'echo "GroupMembership: root"')).facts[1].protection, "Protected");
  assert.equal(collect(fakeMac('echo "Encryption in progress: Percent completed = 12"', 'echo "GroupMembership: root"')).facts[1].protection, "InProgress");
  const broken = collect(fakeMac("exit 1", "exit 1"));
  assert.deepEqual(broken.facts, [{ group: "Local administrators", status: "Unknown" }, { signal: "filevault", protection: "Unknown" }]);
  assert.equal(broken.status, "Unknown", "nothing readable is reported as unknown, never as compliant");
});
