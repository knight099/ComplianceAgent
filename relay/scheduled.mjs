// The relay in a downloaded package: runs the configured checks on a schedule and uploads the
// results. Everything is set in relay.env (written by ComplyOS when the package was downloaded).
//   DB_ENGINE=postgres|mysql|sqlserver  DB_HOST  DB_PORT  DB_NAME  DB_USER  DB_PASSWORD  DB_TLS=verify|any|none
//   SOURCE (the name in ComplyOS)  CONTROL_URL  RELAY_TOKEN  INTERVAL_MINUTES (default 360)
// DB_PASSWORD may be a reference to your own secret store (aws-sm:…, azure-kv:…, vault:…, gcp-sm:…, file:…).
// Optional leaver check (MySQL and SQL Server): HR_INPUT (an HR export path, or zoho-people|workday|darwinbox
// with HR_SCOPE) and MAPPING_FILE (employee ID to database account, JSON).
// Optional activity check (PostgreSQL): ACTIVITY=on reports bulk reads per login from pg_stat_statements.
import { spawn } from "node:child_process";
import { resolveEnvSecrets } from "../lib/secrets.mjs";

await resolveEnvSecrets(["DB_PASSWORD", "RELAY_TOKEN"]);
const env = process.env;
const engine = env.DB_ENGINE;
if (!["postgres", "mysql", "sqlserver"].includes(engine)) throw Error("Set DB_ENGINE to postgres, mysql or sqlserver in relay.env");
for (const k of ["DB_HOST", "DB_NAME", "DB_USER", "DB_PASSWORD", "SOURCE", "CONTROL_URL", "RELAY_TOKEN"])
  if (!env[k]) throw Error(`Set ${k} in relay.env`);
const port = env.DB_PORT || { postgres: "5432", mysql: "3306", sqlserver: "1433" }[engine];
const auth = `${encodeURIComponent(env.DB_USER)}:${encodeURIComponent(env.DB_PASSWORD)}`;
const tls = env.DB_TLS === "any";
const plain = env.DB_TLS === "none"; // only for a database on the same private network
const minutes = Math.max(15, Number(env.INTERVAL_MINUTES || 360));

function jobs() {
  if (engine === "postgres") {
    const ssl = plain ? "sslmode=disable" : tls ? "sslmode=no-verify" : "sslmode=verify-full";
    const url = { SOURCE_DATABASE_URL: `postgres://${auth}@${env.DB_HOST}:${port}/${encodeURIComponent(env.DB_NAME)}?${ssl}` };
    const list = [["relay/classify-postgres.mjs", [env.SOURCE, "--schemas", env.DB_SCHEMAS || "public", "--upload"], url]];
    if (env.ACTIVITY === "on")
      list.push(["relay/postgres-reads.mjs", [env.SOURCE, "--schemas", env.DB_SCHEMAS || "public", "--state", env.STATE_DIR ? env.STATE_DIR + "/reads-state.json" : "reads-state.json", "--upload"], url]);
    return list;
  }
  const url = `${engine}://${auth}@${env.DB_HOST}:${port}/${encodeURIComponent(env.DB_NAME)}`;
  const vars = engine === "mysql"
    ? { MYSQL_URL: url, MYSQL_SOURCE: env.SOURCE, MYSQL_SCHEMAS: env.DB_NAME, MYSQL_TLS: tls ? "insecure" : "" }
    : { SQLSERVER_URL: url, SQLSERVER_SOURCE: env.SOURCE, SQLSERVER_DATABASES: env.DB_NAME, SQLSERVER_TLS: tls ? "insecure" : "" };
  const list = [[`relay/classify-${engine}.mjs`, ["--upload"], vars]];
  if (env.HR_INPUT && env.MAPPING_FILE)
    list.push([`relay/${engine}-access.mjs`, [env.HR_INPUT, env.MAPPING_FILE, ...(env.HR_SCOPE ? [env.HR_SCOPE] : []), "--upload"], vars]);
  return list;
}

function run([script, args, vars]) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [script, ...args], { env: { ...env, ...vars }, stdio: ["ignore", "ignore", "inherit"] });
    child.on("exit", (code) => {
      console.log(new Date().toISOString(), script, code === 0 || code === 2 || code === 3 ? "uploaded" : "failed with exit code " + code);
      done();
    });
  });
}

console.log(`ComplyOS relay for ${env.SOURCE} (${engine}) checks every ${minutes} minutes.`);
for (;;) {
  for (const job of jobs()) await run(job);
  if (env.RUN_ONCE === "1") break;
  await new Promise((r) => setTimeout(r, minutes * 60000));
}
