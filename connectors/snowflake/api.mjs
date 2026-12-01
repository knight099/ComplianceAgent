// Snowflake SQL API (https://<account>.snowflakecomputing.com/api/v2/statements) over HTTPS.
// Auth: key-pair JWT (RS256, signed on the relay with the private key from the customer's secret
// store) or an OAuth access token. No driver needed; every statement is read-only except the
// executor's ALTER USER.
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";

export function accountUrl(account, env = process.env) {
  if (env.SNOWFLAKE_URL) {
    const u = new URL(env.SNOWFLAKE_URL);
    const local = ["127.0.0.1", "localhost"].includes(u.hostname);
    if (!(u.protocol === "https:" || (local && u.protocol === "http:"))) throw Error("SNOWFLAKE_URL must use https");
    return u.origin;
  }
  if (!/^[A-Za-z0-9_-]{1,64}(\.[A-Za-z0-9_-]{1,64}){0,3}$/.test(account ?? "")) throw Error("Set SNOWFLAKE_ACCOUNT to the account identifier, for example myorg-myaccount");
  return `https://${account.toLowerCase()}.snowflakecomputing.com`;
}

// Key-pair JWT as Snowflake documents it: iss = ACCOUNT.USER.SHA256:<public key fingerprint>.
export function keyPairJwt({ account, user, privateKey, now = Date.now() }) {
  const key = createPrivateKey(privateKey);
  const der = createPublicKey(key).export({ type: "spki", format: "der" });
  const fp = "SHA256:" + createHash("sha256").update(der).digest("base64");
  const acct = account.toUpperCase().split(".")[0];
  const sub = `${acct}.${user.toUpperCase()}`;
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = b64({ alg: "RS256", typ: "JWT" });
  const body = b64({ iss: `${sub}.${fp}`, sub, iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 3540 });
  return `${head}.${body}.${sign("sha256", Buffer.from(head + "." + body), key).toString("base64url")}`;
}

// query(sql, binds) -> rows as objects keyed by lower-case column name.
export function snowflakeClient({ account, user, privateKey, token, role, warehouse }, send = fetch, env = process.env) {
  const origin = accountUrl(account, env);
  const auth = token ? { Authorization: "Bearer " + token, "X-Snowflake-Authorization-Token-Type": "OAUTH" }
    : { Authorization: "Bearer " + keyPairJwt({ account, user, privateKey }), "X-Snowflake-Authorization-Token-Type": "KEYPAIR_JWT" };
  if (!token && (!user || !privateKey)) throw Error("Configure SNOWFLAKE_USER and SNOWFLAKE_PRIVATE_KEY (or SNOWFLAKE_TOKEN)");
  return async function query(statement, binds = []) {
    const body = { statement, timeout: 60, ...(role ? { role } : {}), ...(warehouse ? { warehouse } : {}),
      ...(binds.length ? { bindings: Object.fromEntries(binds.map((v, i) => [String(i + 1), { type: typeof v === "number" ? "FIXED" : "TEXT", value: String(v) }])) } : {}) };
    let res = await send(new URL("/api/v2/statements", origin), {
      method: "POST", headers: { ...auth, "Content-Type": "application/json", Accept: "application/json", "User-Agent": "ComplyOS-relay/1" },
      body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(90000),
    });
    let out = await res.json().catch(() => ({}));
    // Long statements answer 202 with a handle; poll it.
    for (let i = 0; res.status === 202 && i < 60; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      res = await send(new URL(`/api/v2/statements/${encodeURIComponent(out.statementHandle)}`, origin), { headers: auth, redirect: "error", signal: AbortSignal.timeout(30000) });
      out = await res.json().catch(() => ({}));
    }
    if (!res.ok) throw Object.assign(Error(`Snowflake returned HTTP ${res.status}${out.message ? ": " + String(out.message).slice(0, 200) : ""}`), { code: out.code });
    const names = (out.resultSetMetaData?.rowType ?? []).map((c) => String(c.name).toLowerCase());
    const rows = (out.data ?? []).map((r) => Object.fromEntries(names.map((n, i) => [n, r[i]])));
    // Further partitions of a large result.
    const parts = out.resultSetMetaData?.partitionInfo?.length ?? 1;
    for (let p = 1; p < Math.min(parts, 50); p++) {
      const more = await send(new URL(`/api/v2/statements/${encodeURIComponent(out.statementHandle)}?partition=${p}`, origin), { headers: auth, redirect: "error", signal: AbortSignal.timeout(30000) });
      if (!more.ok) throw Error("Snowflake result partition failed with HTTP " + more.status);
      for (const r of (await more.json()).data ?? []) rows.push(Object.fromEntries(names.map((n, i) => [n, r[i]])));
    }
    return rows;
  };
}

export const quoteIdent = (s) => '"' + String(s).replace(/"/g, '""') + '"';
