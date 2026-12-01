// Credential references for relays and executors: the customer's credentials stay in the
// customer's own account and are read only on the relay, inside their network, when needed.
// ComplyOS (the server) never receives, stores or logs them.
//
// A setting such as SOURCE_DATABASE_URL, GITHUB_TOKEN or ENTRA_ACCESS_TOKEN may hold either the
// value itself (older setups) or a reference:
//   aws-sm:<secret id>[#json key]        AWS Secrets Manager, read with the relay host's AWS identity
//   azure-kv:<vault name>/<secret name>  Azure Key Vault, read with the relay host's Azure identity (az CLI)
//   vault:<kv v2 path>#<key>             HashiCorp Vault (VAULT_ADDR, and VAULT_TOKEN or VAULT_TOKEN_FILE)
//   gcp-sm:<project>/<secret>            Google Secret Manager (gcloud CLI)
//   env:<NAME>                           another environment variable
//   file:<path>                          a file readable only by the relay's service account
//   local:<name>                         the relay host's encrypted store (node relay/secrets.mjs)
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const run = promisify(execFile);
export const SCHEMES = ["aws-sm", "azure-kv", "vault", "gcp-sm", "env", "file", "local"];
const REF = /^(aws-sm|azure-kv|vault|gcp-sm|env|file|local):(.+)$/;

export class SecretError extends Error {}
// Error messages name the reference, never a value.
const fail = (ref, why) => {
  throw new SecretError(`Could not read secret ${ref}: ${why}`);
};

export function isReference(value) {
  return typeof value === "string" && REF.test(value.trim());
}

// Validates a reference without reading it (used where references are entered or stored).
export function parseReference(ref) {
  const m = String(ref ?? "").trim().match(REF);
  if (!m) throw new SecretError("Not a secret reference. Use one of: " + SCHEMES.map((s) => s + ":…").join(", "));
  const [, scheme, rest] = m;
  const checks = {
    "aws-sm": /^[\w/+=.@-]{1,512}(#[\w.-]{1,128})?$/,
    "azure-kv": /^[a-zA-Z0-9-]{3,24}\/[a-zA-Z0-9-]{1,127}$/,
    vault: /^[\w/.-]{1,512}#[\w.-]{1,128}$/,
    "gcp-sm": /^[a-z][a-z0-9-]{4,29}\/[\w-]{1,255}$/,
    env: /^[A-Z_][A-Z0-9_]{0,127}$/,
    file: /^\/[^\0]{1,1023}$/,
    local: /^[\w.-]{1,128}$/,
  };
  if (!checks[scheme].test(rest)) throw new SecretError(`Invalid ${scheme} reference`);
  return { scheme, rest };
}

const pick = (ref, text, key) => {
  if (!key) return text;
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    fail(ref, "the secret is not JSON, so #" + key + " cannot be read");
  }
  if (typeof doc?.[key] !== "string") fail(ref, "no string field " + key);
  return doc[key];
};

const cache = new Map();
export function clearSecretCache() {
  cache.clear();
}

export async function resolveSecret(ref, { env = process.env, exec = run } = {}) {
  const { scheme, rest } = parseReference(ref);
  if (cache.has(ref)) return cache.get(ref);
  let value;
  switch (scheme) {
    case "env":
      value = env[rest];
      if (!value) fail(ref, "the variable is empty");
      break;
    case "file":
      try {
        value = readFileSync(rest, "utf8").replace(/\r?\n$/, "");
      } catch (e) {
        fail(ref, e.code ?? "unreadable");
      }
      break;
    case "aws-sm": {
      const [id, key] = rest.split("#");
      try {
        value = (await exec("aws", ["secretsmanager", "get-secret-value", "--secret-id", id, "--query", "SecretString", "--output", "text"], { timeout: 30000 })).stdout.replace(/\n$/, "");
      } catch (e) {
        fail(ref, "AWS Secrets Manager refused (" + (String(e.stderr ?? "").match(/\((\w+)\)/)?.[1] ?? "error") + ")");
      }
      value = pick(ref, value, key);
      break;
    }
    case "azure-kv": {
      const [vaultName, name] = rest.split("/");
      try {
        value = (await exec("az", ["keyvault", "secret", "show", "--vault-name", vaultName, "--name", name, "--query", "value", "-o", "tsv"], { timeout: 30000 })).stdout.replace(/\n$/, "");
      } catch {
        fail(ref, "Azure Key Vault refused");
      }
      break;
    }
    case "gcp-sm": {
      const [project, name] = rest.split("/");
      try {
        value = (await exec("gcloud", ["secrets", "versions", "access", "latest", "--secret", name, "--project", project], { timeout: 30000 })).stdout;
      } catch {
        fail(ref, "Google Secret Manager refused");
      }
      break;
    }
    case "vault": {
      const [path, key] = rest.split("#");
      const addr = env.VAULT_ADDR;
      const token = env.VAULT_TOKEN || (env.VAULT_TOKEN_FILE ? readFileSync(env.VAULT_TOKEN_FILE, "utf8").trim() : "");
      if (!addr || !token) fail(ref, "set VAULT_ADDR and VAULT_TOKEN or VAULT_TOKEN_FILE");
      const url = new URL(addr.replace(/\/$/, "") + "/v1/" + path.replace(/^\//, ""));
      if (url.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(url.hostname)) fail(ref, "VAULT_ADDR must use https");
      let res;
      try {
        res = await fetch(url, { headers: { "X-Vault-Token": token }, redirect: "error", signal: AbortSignal.timeout(15000) });
      } catch {
        fail(ref, "Vault unreachable");
      }
      if (!res.ok) fail(ref, "Vault returned HTTP " + res.status);
      const body = await res.json();
      const data = body?.data?.data ?? body?.data;
      if (typeof data?.[key] !== "string") fail(ref, "no string field " + key);
      value = data[key];
      break;
    }
    case "local":
      value = localStore(env).get(rest);
      if (value === undefined) fail(ref, "not in the relay's encrypted store");
      break;
  }
  if (!value) fail(ref, "empty");
  cache.set(ref, value);
  return value;
}

// Reads a setting: a reference is resolved on the relay; a plain value is returned as it is.
export async function secretSetting(name, { env = process.env, required = true, exec } = {}) {
  const raw = env[name];
  if (!raw) {
    if (required) throw new SecretError(`Configure ${name} (a value or a secret reference such as aws-sm:… or vault:…)`);
    return undefined;
  }
  return isReference(raw) ? resolveSecret(raw.trim(), { env, exec }) : raw;
}

// ---------- the relay host's encrypted store ----------
// AES-256-GCM, key in a separate file (COMPLYOS_SECRET_KEY_FILE, default /etc/complyos/secret.key,
// mode 0600), store in COMPLYOS_SECRET_STORE (default /var/lib/complyos/secrets.enc).
export function localStore(env = process.env) {
  const keyFile = env.COMPLYOS_SECRET_KEY_FILE || "/etc/complyos/secret.key";
  const storeFile = env.COMPLYOS_SECRET_STORE || "/var/lib/complyos/secrets.enc";
  const key = () => {
    if (!existsSync(keyFile)) {
      mkdirSync(dirname(keyFile), { recursive: true, mode: 0o700 });
      writeFileSync(keyFile, randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" });
    }
    const k = Buffer.from(readFileSync(keyFile, "utf8").trim(), "hex");
    if (k.length !== 32) throw new SecretError("The secret key file must hold 32 bytes in hex");
    return k;
  };
  const load = () => {
    if (!existsSync(storeFile)) return {};
    const raw = readFileSync(storeFile);
    const d = createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    try {
      return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8"));
    } catch {
      throw new SecretError("The relay's secret store was changed or the key does not match");
    }
  };
  const save = (data) => {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", key(), iv);
    const body = Buffer.concat([c.update(JSON.stringify(data), "utf8"), c.final()]);
    mkdirSync(dirname(storeFile), { recursive: true, mode: 0o700 });
    const tmp = storeFile + ".tmp";
    writeFileSync(tmp, Buffer.concat([iv, c.getAuthTag(), body]), { mode: 0o600 });
    renameSync(tmp, storeFile);
  };
  return {
    get: (name) => load()[name],
    set: (name, value) => {
      if (!/^[\w.-]{1,128}$/.test(name)) throw new SecretError("Names use letters, digits, dot, dash and underscore");
      save({ ...load(), [name]: value });
    },
    delete: (name) => {
      const d = load();
      const had = name in d;
      delete d[name];
      save(d);
      return had;
    },
    names: () => Object.keys(load()).sort(),
  };
}

// Server-side guard: a field that must hold a reference, never a credential.
export function requireReference(value, what = "credential") {
  if (value === undefined || value === null || value === "") return null;
  try {
    parseReference(value);
  } catch {
    throw new SecretError(`Enter the ${what} as a reference to your own secret store (for example aws-sm:prod/payroll-reader or vault:secret/data/payroll#url), not the credential itself`);
  }
  return String(value).trim();
}

// At start-up of a relay command: replace each named setting that holds a reference with the
// value read from the customer's secret store. Plain values are left as they are.
export async function resolveEnvSecrets(names, { env = process.env, exec } = {}) {
  for (const name of names) {
    const raw = env[name];
    if (raw && isReference(raw)) env[name] = await resolveSecret(raw.trim(), { env, exec });
  }
}
