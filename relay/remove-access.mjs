// Executor for approved leaver access removals. Run on a host that holds write credentials
// for exactly one source, separate from the read-only relay.
//
//   CONTROL_URL=https://complyos.example.com EXECUTOR_TOKEN=... \
//   GITHUB_TOKEN=<admin:org token>        (github sources)
//   ENTRA_ACCESS_TOKEN=<User.EnableDisableAccount.All token>   (entra sources)
//   M365_ACCESS_TOKEN=<Files.ReadWrite.All token>             (m365 sources)
//   MYSQL_EXECUTOR_URL=mysql://executor:...@db:3306/  (mysql sources; CREATE USER and CONNECTION_ADMIN only)
//   OKTA_ORG_URL=https://acme.okta.com OKTA_API_TOKEN=<okta.users.manage>   (okta sources)
//   AD_URL=ldaps://dc1 AD_BASE_DN=DC=corp,DC=example,DC=com AD_EXECUTOR_BIND_DN=... AD_EXECUTOR_PASSWORD=...  (ad sources; write userAccountControl only)
//   SNOWFLAKE_ACCOUNT=... SNOWFLAKE_EXECUTOR_USER=... SNOWFLAKE_EXECUTOR_KEY=... SNOWFLAKE_EXECUTOR_ROLE=USERADMIN  (snowflake sources)
//   SQLSERVER_EXECUTOR_URL=sqlserver://executor:...@db:1433/master  (sqlserver sources; ALTER ANY LOGIN, ALTER ANY CONNECTION)
//   AWS profile with iam:UpdateAccessKey, iam:DeleteLoginProfile, iam:ListAccessKeys, iam:Update/ListServiceSpecificCredential(s),
//   iam:Update/ListSSHPublicKey(s), iam:Update/ListSigningCertificate(s), iam:PutUserPolicy  (aws sources)
//   node relay/remove-access.mjs [--once]
//
// Automatic re-check: set RECHECK_COMMAND to the read-only audit for this source, for example
//   RECHECK_COMMAND="node relay/github-access.mjs /secure/hr.json /secure/github-logins.json --upload"
// It runs after every executed removal with the read-only relay's environment
// (RECHECK_RELAY_TOKEN, RECHECK_GITHUB_TOKEN, RECHECK_ENTRA_ACCESS_TOKEN), so an independent
// identity confirms the result.
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { executeRemoval } from "../connectors/remove-access.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["EXECUTOR_TOKEN", "GITHUB_TOKEN", "ENTRA_ACCESS_TOKEN", "M365_ACCESS_TOKEN", "MYSQL_EXECUTOR_URL", "RECHECK_MYSQL_URL", "SQLSERVER_EXECUTOR_URL", "RECHECK_SQLSERVER_URL", "OKTA_API_TOKEN", "RECHECK_OKTA_API_TOKEN", "AD_EXECUTOR_PASSWORD", "RECHECK_AD_BIND_PASSWORD", "SNOWFLAKE_EXECUTOR_KEY", "RECHECK_SNOWFLAKE_PRIVATE_KEY"]);

const exec = promisify(execFile);
const control = new URL(process.env.CONTROL_URL);
if (control.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(control.hostname)) throw Error("HTTPS required");
if (!process.env.EXECUTOR_TOKEN) throw Error("Configure EXECUTOR_TOKEN");
const headers = { Authorization: "Bearer " + process.env.EXECUTOR_TOKEN };
const run = async (args) =>
  JSON.parse((await exec("aws", [...args, "--output", "json"], { timeout: 60000 })).stdout || "{}");

function recheck() {
  const command = process.env.RECHECK_COMMAND;
  if (!command) return Promise.resolve();
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, CONTROL_URL: process.env.CONTROL_URL,
    RELAY_TOKEN: process.env.RECHECK_RELAY_TOKEN, GITHUB_TOKEN: process.env.RECHECK_GITHUB_TOKEN,
    GITHUB_ORG: process.env.GITHUB_ORG, ENTRA_ACCESS_TOKEN: process.env.RECHECK_ENTRA_ACCESS_TOKEN,
    ENTRA_TENANT: process.env.ENTRA_TENANT, AWS_ACCOUNT_ID: process.env.AWS_ACCOUNT_ID,
    AWS_PROFILE: process.env.RECHECK_AWS_PROFILE,
    M365_ACCESS_TOKEN: process.env.RECHECK_M365_ACCESS_TOKEN, M365_TENANT: process.env.M365_TENANT,
    MYSQL_URL: process.env.RECHECK_MYSQL_URL, MYSQL_SOURCE: process.env.MYSQL_SOURCE,
    AD_URL: process.env.AD_URL, AD_BASE_DN: process.env.AD_BASE_DN, AD_SOURCE: process.env.AD_SOURCE,
    AD_BIND_DN: process.env.RECHECK_AD_BIND_DN, AD_BIND_PASSWORD: process.env.RECHECK_AD_BIND_PASSWORD,
    SNOWFLAKE_ACCOUNT: process.env.SNOWFLAKE_ACCOUNT, SNOWFLAKE_SOURCE: process.env.SNOWFLAKE_SOURCE, SNOWFLAKE_USER: process.env.RECHECK_SNOWFLAKE_USER,
    SNOWFLAKE_PRIVATE_KEY: process.env.RECHECK_SNOWFLAKE_PRIVATE_KEY, SNOWFLAKE_ROLE: process.env.RECHECK_SNOWFLAKE_ROLE, SNOWFLAKE_WAREHOUSE: process.env.SNOWFLAKE_WAREHOUSE,
    OKTA_ORG_URL: process.env.OKTA_ORG_URL, OKTA_API_TOKEN: process.env.RECHECK_OKTA_API_TOKEN,
    SQLSERVER_URL: process.env.RECHECK_SQLSERVER_URL, SQLSERVER_SOURCE: process.env.SQLSERVER_SOURCE,
  };
  return new Promise((resolve) => {
    const child = spawn("sh", ["-c", command], { env, stdio: ["ignore", "ignore", "inherit"] });
    child.on("exit", (code) => {
      console.log("Re-check finished with exit code", code);
      resolve();
    });
  });
}

async function once() {
  const res = await fetch(new URL("/api/v1/access-removals/queue", control), { headers, signal: AbortSignal.timeout(30000) });
  if (res.status === 204) return false;
  if (!res.ok) throw Error("Queue read failed with HTTP " + res.status);
  const work = await res.json();
  let outcome = "executed";
  let detail;
  // Keep the lease alive while the action runs (the lease is 5 minutes; renew every minute).
  const renew = setInterval(async () => {
    try {
      const r = await fetch(new URL("/api/v1/access-removals/queue", control), {
        method: "PATCH", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ id: work.id }), signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) console.error("Lease renewal refused with HTTP " + r.status + " for", work.id);
    } catch (e) {
      console.error("Lease renewal failed for", work.id, e.name);
    }
  }, 60000);
  try {
    const token = { entra: process.env.ENTRA_ACCESS_TOKEN, m365: process.env.M365_ACCESS_TOKEN, okta: process.env.OKTA_API_TOKEN }[work.system] ?? process.env.GITHUB_TOKEN;
    if (work.system === "mysql") {
      const { mysqlQuery } = await import("../connectors/mysql/connect.mjs");
      const db = await mysqlQuery(process.env.MYSQL_EXECUTOR_URL);
      try {
        detail = await executeRemoval(work, { mysql: db.query }, { run });
      } finally {
        await db.end();
      }
    } else if (work.system === "sqlserver") {
      const { sqlserverQuery } = await import("../connectors/sqlserver/connect.mjs");
      const db = await sqlserverQuery(process.env.SQLSERVER_EXECUTOR_URL);
      try {
        detail = await executeRemoval(work, { sqlserver: db.query }, { run });
      } finally {
        await db.end();
      }
    } else if (work.system === "snowflake") {
      const { snowflakeClient } = await import("../connectors/snowflake/api.mjs");
      const query = snowflakeClient({ account: process.env.SNOWFLAKE_ACCOUNT, user: process.env.SNOWFLAKE_EXECUTOR_USER, privateKey: process.env.SNOWFLAKE_EXECUTOR_KEY,
        role: process.env.SNOWFLAKE_EXECUTOR_ROLE, warehouse: process.env.SNOWFLAKE_WAREHOUSE });
      detail = await executeRemoval(work, { snowflake: query }, { run });
    } else if (work.system === "ad") {
      const { adDirectory } = await import("../connectors/ad/connect.mjs");
      const directory = await adDirectory(process.env.AD_URL, process.env.AD_EXECUTOR_BIND_DN, process.env.AD_EXECUTOR_PASSWORD);
      try {
        detail = await executeRemoval(work, { directory, baseDn: process.env.AD_BASE_DN }, { run });
      } finally {
        await directory.end();
      }
    } else detail = await executeRemoval(work, { token, oktaUrl: process.env.OKTA_ORG_URL }, { run });
  } catch (e) {
    outcome = "failed";
    detail = e.message;
  } finally {
    clearInterval(renew);
  }
  const done = await fetch(new URL("/api/v1/access-removals/queue", control), {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ id: work.id, outcome, detail }),
    signal: AbortSignal.timeout(30000),
  });
  if (!done.ok) throw Error("Receipt rejected with HTTP " + done.status);
  console.log(work.action, work.id, "attempt " + (work.attempt ?? 1), outcome, detail);
  if (outcome === "executed") await recheck();
  return true;
}

const loop = !process.argv.includes("--once");
do {
  try {
    while (await once());
  } catch (e) {
    console.error(e.message);
  }
  if (loop) await new Promise((r) => setTimeout(r, 30000));
} while (loop);
