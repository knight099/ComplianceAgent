import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { macInstaller, windowsInstaller } from "../lib/fleet.mjs";
import { verifyDeviceUpload } from "../lib/evidence.mjs";

const SERVER = "https://acme.complyos.example";
const TOKEN = "cfd_" + "A".repeat(32);

test("installers carry this account's server and deployment token, and the collectors whole", () => {
  const win = windowsInstaller(SERVER, TOKEN);
  assert.match(win, /\$Server = 'https:\/\/acme\.complyos\.example'/);
  assert.match(win, new RegExp("\\$Token = '" + TOKEN + "'"));
  assert.ok(win.includes("Get-BitLockerVolume"), "Windows collector embedded");
  assert.ok(win.includes("-UserId 'SYSTEM'"), "runs as SYSTEM from device management");
  assert.ok(win.includes("if (-not (Test-Path -LiteralPath $Config))"), "re-running does not enroll again");
  assert.equal(win.match(/^'@/gm).length, 1, "the here-string closes once");
  const mac = macInstaller(SERVER, TOKEN);
  assert.match(mac, /^#!\/bin\/sh/);
  assert.ok(mac.includes("SERVER='https://acme.complyos.example'") && mac.includes(`TOKEN='${TOKEN}'`));
  assert.ok(mac.includes("fdesetup status") && mac.includes("/Library/LaunchDaemons/com.complyos.posture.plist"));
  assert.ok(!/python/.test(mac.split("COMPLYOS_COLLECTOR_END")[1]), "no Python needed");
  execFileSync("sh", ["-n"], { input: mac });
  assert.ok(windowsInstaller(SERVER, "x'y").includes("$Token = 'x''y'"), "single quotes are doubled in PowerShell");
});

test("the macOS collector signs a bundle the server accepts", () => {
  const dir = mkdtempSync(join(tmpdir(), "mac-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const key = "0123456789abcdef".repeat(4); // gitleaks:allow (made-up test key)
  writeFileSync(join(dir, "device.json"), JSON.stringify({ device: "MacBook-Pro-1a2b3c", key, url: "" }));
  const stub = (name, body) => { writeFileSync(join(bin, name), "#!/bin/sh\n" + body + "\n"); chmodSync(join(bin, name), 0o755); };
  // plutil -extract FIELD raw -o - FILE
  stub("plutil", `${process.execPath} -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[2],"utf8")); const v=j[process.argv[1]]; if(v===undefined) process.exit(1); process.stdout.write(String(v))' "$2" "$6"`);
  stub("fdesetup", "echo 'FileVault is On.'");
  stub("dscl", "echo 'GroupMembership: root asha it-admin'");
  const path = [bin, "/usr/bin", "/bin"].join(":");
  execFileSync("sh", ["collectors/macos-posture.sh", dir], { env: { COMPLYOS_PATH: path } });
  const bundle = JSON.parse(readFileSync(join(dir, "latest.bundle"), "utf8"));
  const { observation } = verifyDeviceUpload(bundle, { "MacBook-Pro-1a2b3c": { key, organization: "acme" } });
  assert.equal(observation.collector, "macos-posture/1");
  assert.deepEqual(observation.facts, [
    { group: "Local administrators", members: ["root", "asha", "it-admin"], status: "Observed" },
    { signal: "filevault", protection: "Protected" },
  ]);
  const tampered = { ...bundle, mac: bundle.mac.replace(/^./, (c) => (c === "0" ? "1" : "0")) };
  assert.throws(() => verifyDeviceUpload(tampered, { "MacBook-Pro-1a2b3c": { key, organization: "acme" } }), /signature/);
  // FileVault off and dscl unavailable.
  stub("fdesetup", "echo 'FileVault is Off.'");
  stub("dscl", "exit 1");
  execFileSync("sh", ["collectors/macos-posture.sh", dir], { env: { COMPLYOS_PATH: path } });
  const off = verifyDeviceUpload(JSON.parse(readFileSync(join(dir, "latest.bundle"), "utf8")), { "MacBook-Pro-1a2b3c": { key, organization: "acme" } }).observation;
  assert.deepEqual(off.facts[1], { signal: "filevault", protection: "Unencrypted" });
  assert.equal(off.status, "Observed");
});
