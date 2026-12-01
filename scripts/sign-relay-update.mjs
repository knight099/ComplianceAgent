// Create a signed update manifest for Go relays, with one entry per platform.
// Usage:
//   node scripts/sign-relay-update.mjs <version> <vendor-private-key.pem> <base download URL> agent/dist/complyos-relay-* > manifest.json
// The platform comes from each file name (complyos-relay-<os>-<arch>[.exe]); the download URL is
// <base URL>/<file name>. Each entry signs version, platform, hash and URL together, and relays
// refuse anything not newer than what they run.
// Generate the vendor key once:  openssl genpkey -algorithm ed25519 -out relay-update-key.pem
// Its public key (base64, for agent/build.sh UPDATE_KEY):
//   openssl pkey -in relay-update-key.pem -pubout -outform DER | tail -c 32 | base64
// Keep the private key offline. Point RELAY_UPDATE_MANIFEST on the app at the manifest file.
import { createHash, createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const [version, keyFile, base, ...binaries] = process.argv.slice(2);
if (!version || !keyFile || !base || !binaries.length)
  throw Error("Usage: sign-relay-update.mjs <version> <key.pem> <base URL> <binaries...>");
if (!/^v?\d+(\.\d+)*$/.test(version)) throw Error("Version must be dotted numbers, e.g. 1.4.0");
if (!base.startsWith("https://")) throw Error("The download URL must use HTTPS");
const key = createPrivateKey(readFileSync(keyFile));
const releases = binaries.map((file) => {
  const m = basename(file).match(/^complyos-relay-([a-z0-9]+)-([a-z0-9]+)(\.exe)?$/);
  if (!m) throw Error("Unexpected file name " + file + " (expected complyos-relay-<os>-<arch>)");
  const [, os, arch] = m;
  const url = base.replace(/\/$/, "") + "/" + basename(file);
  const sha256 = createHash("sha256").update(readFileSync(file)).digest("hex");
  const message = `complyos-relay-update/v2\n${version}\n${os}/${arch}\n${sha256}\n${url}`;
  return { version, os, arch, url, sha256, signature: sign(null, Buffer.from(message), key).toString("base64") };
});
console.log(JSON.stringify({ releases }, null, 2));
