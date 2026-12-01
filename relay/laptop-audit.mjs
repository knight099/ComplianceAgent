import { readFile } from "node:fs/promises";
import { auditLaptops } from "../connectors/intune/index.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["INTUNE_ACCESS_TOKEN"]);

if (process.argv.length !== 3) throw Error("Supply the issued-laptop inventory JSON path");
const inventory = JSON.parse(await readFile(process.argv[2], "utf8"));
console.log(JSON.stringify(await auditLaptops(inventory, process.env.INTUNE_ACCESS_TOKEN), null, 2));
