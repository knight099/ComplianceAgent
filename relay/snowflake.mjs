// Usage (on the relay):
//   SNOWFLAKE_ACCOUNT=myorg-myaccount SNOWFLAKE_USER=COMPLYOS_READER SNOWFLAKE_PRIVATE_KEY=aws-sm:complyos/snowflake#key \
//   SNOWFLAKE_ROLE=COMPLYOS_READ SNOWFLAKE_WAREHOUSE=COMPLYOS_WH SNOWFLAKE_SOURCE=snowflake:myorg-myaccount \
//     node relay/snowflake.mjs leavers <hr input> /secure/snowflake-users.json [hr scope] [--upload]
//     SNOWFLAKE_DATABASES=ANALYTICS,HR node relay/snowflake.mjs classify [--sample-rows 100] [--upload]
import { readFile } from "node:fs/promises";
import { readHrInput } from "../connectors/hr/input.mjs";
import { snowflakeClient } from "../connectors/snowflake/api.mjs";
import { auditSnowflakeLeavers, classifySnowflake } from "../connectors/snowflake/index.mjs";
import { uploadLeaverReport } from "./leaver-upload.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["SNOWFLAKE_PRIVATE_KEY", "SNOWFLAKE_TOKEN", "RELAY_TOKEN"]);

const env = process.env;
const [mode, ...rest] = process.argv.slice(2);
const upload = rest.includes("--upload");
const query = snowflakeClient({ account: env.SNOWFLAKE_ACCOUNT, user: env.SNOWFLAKE_USER, privateKey: env.SNOWFLAKE_PRIVATE_KEY, token: env.SNOWFLAKE_TOKEN,
  role: env.SNOWFLAKE_ROLE, warehouse: env.SNOWFLAKE_WAREHOUSE });
if (mode === "leavers") {
  const [hr, mappingPath, scopePath] = rest.filter((a) => !a.startsWith("--"));
  if (!hr || !mappingPath) throw Error("Supply the HR input and the reviewed employee-to-Snowflake-user JSON");
  const report = await auditSnowflakeLeavers(await readHrInput(hr, scopePath), { source: env.SNOWFLAKE_SOURCE, mapping: JSON.parse(await readFile(mappingPath, "utf8")) }, query);
  if (upload) console.error("Uploaded", await uploadLeaverReport(report));
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.summary.retained ? 2 : report.summary.unknown ? 3 : 0;
} else if (mode === "classify") {
  const i = rest.indexOf("--sample-rows");
  const report = await classifySnowflake(query, { source: env.SNOWFLAKE_SOURCE, databases: (env.SNOWFLAKE_DATABASES ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    sampleRows: i >= 0 ? Number(rest[i + 1]) || 0 : 100 });
  if (upload) {
    const control = new URL(env.CONTROL_URL);
    if (control.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(control.hostname)) throw Error("HTTPS required");
    const res = await fetch(new URL("/api/v1/classifications", control), { method: "POST", headers: { Authorization: "Bearer " + env.RELAY_TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify(report), signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw Error("Upload failed with HTTP " + res.status);
    console.error("Uploaded", (await res.json()).id);
  }
  console.log(JSON.stringify(report, null, 2));
} else throw Error("Usage: node relay/snowflake.mjs leavers|classify …");
