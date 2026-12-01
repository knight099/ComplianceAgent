import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearSecretCache, isReference, localStore, parseReference, requireReference, resolveEnvSecrets, resolveSecret, secretSetting } from "../lib/secrets.mjs";

const dir = mkdtempSync(join(tmpdir(), "complyos-secrets-"));
const storeEnv = { COMPLYOS_SECRET_KEY_FILE: join(dir, "secret.key"), COMPLYOS_SECRET_STORE: join(dir, "secrets.enc") };

test("references are recognized and validated; raw credentials are refused where a reference is required", () => {
  for (const r of ["aws-sm:prod/payroll-reader#url", "azure-kv:contoso-kv/entra-reader", "vault:secret/data/payroll#url", "gcp-sm:my-project/github", "env:PAYROLL_URL", "file:/run/secrets/x", "local:payroll-db"])
    assert.ok(isReference(r), r) || parseReference(r);
  assert.equal(isReference("postgres://reader:pw@db/payroll"), false);
  assert.throws(() => parseReference("vault:secret/data/x"), /Invalid vault/);
  assert.throws(() => requireReference("ghp_abcdefghijklmnopqrstuvwxyz0123456789", "GitHub token"), /reference to your own secret store/);
  assert.equal(requireReference("aws-sm:prod/github#token"), "aws-sm:prod/github#token");
});

test("each store is read on the relay, and errors never contain the value", async (t) => {
  clearSecretCache();
  writeFileSync(join(dir, "token"), "file-value\n");
  assert.equal(await resolveSecret("env:SOME_TOKEN", { env: { SOME_TOKEN: "env-value" } }), "env-value");
  assert.equal(await resolveSecret("file:" + join(dir, "token")), "file-value");
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push(cmd + " " + args.join(" "));
    if (cmd === "aws" && args.includes("prod/db")) return { stdout: '{"url":"postgres://reader:pw@db/payroll"}\n' };
    if (cmd === "az") return { stdout: "kv-value\n" };
    const e = new Error("failed"); e.stderr = "An error occurred (AccessDeniedException) when calling GetSecretValue: secret-material-should-not-leak"; throw e;
  };
  assert.equal(await resolveSecret("aws-sm:prod/db#url", { exec }), "postgres://reader:pw@db/payroll");
  assert.equal(await resolveSecret("azure-kv:contoso-kv/entra-reader", { exec }), "kv-value");
  await assert.rejects(resolveSecret("aws-sm:prod/denied", { exec }), (e) => /AccessDeniedException/.test(e.message) && !/secret-material/.test(e.message));
  assert.ok(calls[0].startsWith("aws secretsmanager get-secret-value --secret-id prod/db"));

  const vault = createServer((req, res) => {
    if (req.headers["x-vault-token"] !== "vt" || req.url !== "/v1/secret/data/payroll") return res.writeHead(403).end();
    res.end(JSON.stringify({ data: { data: { url: "vault-value" } } }));
  });
  await new Promise((r) => vault.listen(0, "127.0.0.1", r));
  t.after(() => vault.close());
  const venv = { VAULT_ADDR: "http://127.0.0.1:" + vault.address().port, VAULT_TOKEN: "vt" };
  assert.equal(await resolveSecret("vault:secret/data/payroll#url", { env: venv }), "vault-value");
  await assert.rejects(resolveSecret("vault:secret/data/other#url", { env: venv }), /HTTP 403/);
  clearSecretCache(); // values are cached for one relay run
  await assert.rejects(resolveSecret("vault:secret/data/payroll#url", { env: { ...venv, VAULT_ADDR: "http://vault.example.com" } }), /https/);
});

test("the relay's encrypted store: round trip, tamper detection, and settings resolved in place", async () => {
  clearSecretCache();
  const store = localStore(storeEnv);
  store.set("payroll-db", "postgres://reader:Sup3r@db/payroll");
  assert.deepEqual(store.names(), ["payroll-db"]);
  assert.ok(!readFileSync(storeEnv.COMPLYOS_SECRET_STORE).toString("latin1").includes("Sup3r"), "encrypted at rest");
  const env = { ...storeEnv, SOURCE_DATABASE_URL: "local:payroll-db", GITHUB_TOKEN: "plain-old-value" };
  await resolveEnvSecrets(["SOURCE_DATABASE_URL", "GITHUB_TOKEN", "MISSING"], { env });
  assert.equal(env.SOURCE_DATABASE_URL, "postgres://reader:Sup3r@db/payroll");
  assert.equal(env.GITHUB_TOKEN, "plain-old-value", "older plain settings keep working");
  assert.equal(await secretSetting("GITHUB_TOKEN", { env }), "plain-old-value");
  const raw = readFileSync(storeEnv.COMPLYOS_SECRET_STORE);
  raw[raw.length - 1] ^= 1;
  writeFileSync(storeEnv.COMPLYOS_SECRET_STORE, raw);
  assert.throws(() => localStore(storeEnv).get("payroll-db"), /changed or the key does not match/);
});

test("the store CLI never prints a value", () => {
  const env = { ...process.env, COMPLYOS_SECRET_KEY_FILE: join(dir, "cli.key"), COMPLYOS_SECRET_STORE: join(dir, "cli.enc") };
  const out = (args, input) => execFileSync("node", ["relay/secrets.mjs", ...args], { env, input, encoding: "utf8" });
  assert.match(out(["set", "entra-reader"], "TopSecretValue123\n"), /Stored entra-reader\. Use it as local:entra-reader/);
  assert.equal(out(["list"]).trim(), "entra-reader");
  const check = out(["check", "local:entra-reader"]);
  assert.match(check, /ok: local:entra-reader resolved \(17 characters\)/);
  assert.ok(!check.includes("TopSecret"));
});
