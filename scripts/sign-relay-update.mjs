// Create a signed update manifest for Go relays.
// Usage: node scripts/sign-relay-update.mjs <binary> <version> <download URL> <vendor-private-key.pem> > manifest.json
// Generate the vendor key once:  openssl genpkey -algorithm ed25519 -out relay-update-key.pem
// Its public key (base64, for agent/build.sh UPDATE_KEY):
//   openssl pkey -in relay-update-key.pem -pubout -outform DER | tail -c 32 | base64
// Keep the private key offline. Point RELAY_UPDATE_MANIFEST on the app at the manifest file.
import { createHash, createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";

const [binary, version, url, keyFile] = process.argv.slice(2);
if (!binary || !version || !url || !keyFile) throw Error("Usage: sign-relay-update.mjs <binary> <version> <url> <key.pem>");
if (!url.startsWith("https://")) throw Error("The download URL must use HTTPS");
const sha256 = createHash("sha256").update(readFileSync(binary)).digest("hex");
const message = `complyos-relay-update\n${version}\n${sha256}\n${url}`;
const signature = sign(null, Buffer.from(message), createPrivateKey(readFileSync(keyFile))).toString("base64");
console.log(JSON.stringify({ version, url, sha256, signature }, null, 2));
