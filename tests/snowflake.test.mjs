import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, verify, createPublicKey, createHash } from "node:crypto";
import { keyPairJwt, snowflakeClient } from "../connectors/snowflake/api.mjs";
import { auditSnowflakeLeavers, classifySnowflake, disableSnowflakeUser, normalizeMapping } from "../connectors/snowflake/index.mjs";
import { executeRemoval } from "../connectors/remove-access.mjs";
import { validateLeaverReport } from "../lib/leaver-access-contract.mjs";
import { validateClassification } from "../lib/data-classification.mjs";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });

// Simulated Snowflake SQL API: checks the JWT, answers SHOW USERS / SHOW GRANTS / ALTER USER and
// classification queries, and splits large results into partitions.
function snowflake() {
  const users = [
    { name: "ASHA", disabled: "false", default_role: "ANALYST" },
    { name: "RAVI", disabled: "true", default_role: "PUBLIC" },
    { name: "COMPLYOS_READER", disabled: "false" },
  ];
  const grants = { ASHA: ["ANALYST", "PAYROLL_READ"] };
  const rows = Array.from({ length: 30 }, (_, i) => ["Person " + i, "ABCPE" + String(i).padStart(4, "0") + "F", "p" + i + "@mail.example"]);
  const statements = [];
  const handles = new Map();
  const result = (names, data, partitions = 1) => {
    const handle = "h" + handles.size;
    const per = Math.ceil(data.length / partitions);
    const parts = Array.from({ length: partitions }, (_, p) => data.slice(p * per, (p + 1) * per));
    handles.set(handle, parts);
    return { statementHandle: handle, resultSetMetaData: { rowType: names.map((name) => ({ name })), partitionInfo: parts.map(() => ({})) }, data: parts[0] };
  };
  const json = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
  const send = async (url, init = {}) => {
    const jwt = init.headers.Authorization.slice(7);
    const [h, b, sig] = jwt.split(".");
    assert.ok(verify("sha256", Buffer.from(h + "." + b), createPublicKey(publicKey), Buffer.from(sig, "base64url")), "JWT signed with the relay's key");
    const claims = JSON.parse(Buffer.from(b, "base64url"));
    const fp = "SHA256:" + createHash("sha256").update(createPublicKey(publicKey).export({ type: "spki", format: "der" })).digest("base64");
    assert.equal(claims.iss, "MYORG-ACCT.COMPLYOS_READER." + fp);
    if (url.pathname.startsWith("/api/v2/statements/")) {
      const parts = handles.get(url.pathname.split("/").pop());
      return json({ data: parts[Number(url.searchParams.get("partition"))] });
    }
    const body = JSON.parse(init.body);
    const s = body.statement;
    statements.push(s);
    const bind = (n) => body.bindings?.[n]?.value;
    if (s === "SHOW USERS") return json(result(["name", "disabled", "default_role"], users.map((u) => [u.name, u.disabled, u.default_role ?? null])));
    if (s === "SHOW USERS LIKE ?") return json(result(["name", "disabled"], users.filter((u) => u.name === bind("1").toUpperCase()).map((u) => [u.name, u.disabled])));
    let m;
    if ((m = /^SHOW GRANTS TO USER "(.+)"$/.exec(s))) return json(result(["role"], (grants[m[1]] ?? []).map((r) => [r])));
    if ((m = /^ALTER USER "(.+)" SET DISABLED = TRUE$/.exec(s))) {
      users.find((u) => u.name === m[1]).disabled = "true";
      return json(result(["status"], [["Statement executed successfully."]]));
    }
    if (s.includes("INFORMATION_SCHEMA.COLUMNS")) return json(result(["s", "t", "c", "type", "est"], [
      ["PUBLIC", "EMPLOYEES", "FULL_NAME", "TEXT", "30"], ["PUBLIC", "EMPLOYEES", "PAN_NO", "TEXT", "30"], ["PUBLIC", "EMPLOYEES", "EMAIL", "TEXT", "30"],
      ["PUBLIC", "PRODUCTS", "SKU", "TEXT", "2"]]));
    if (s.includes("POLICY_REFERENCES")) return json(result(["s", "t", "c"], [["PUBLIC", "EMPLOYEES", "EMAIL"]]));
    if (s.includes('FROM "HR"."PUBLIC"."EMPLOYEES"')) return json(result(["full_name", "pan_no", "email"], rows, 3));
    if (s.includes('FROM "HR"."PUBLIC"."PRODUCTS"')) return json(result(["sku"], [["SKU-1"], ["SKU-2"]]));
    return json({ message: "unexpected " + s }, 422);
  };
  return { send, users, statements };
}

const env = { SNOWFLAKE_URL: "http://127.0.0.1:9" };
const scope = { hrObserved: new Date().toISOString(), employees: [["E1", "terminated"], ["E2", "terminated"], ["E3", "terminated"], ["E4", "terminated"]].map(([id, status]) => ({ id, status })) };

test("Snowflake: leavers with roles, disable, re-check (key-pair JWT, SQL API)", async () => {
  const sf = snowflake();
  const query = snowflakeClient({ account: "myorg-acct", user: "complyos_reader", privateKey }, sf.send, env);
  assert.throws(() => normalizeMapping({ E1: "asha", E2: "ASHA" }), /two employees/);
  const report = validateLeaverReport(await auditSnowflakeLeavers(scope, { source: "snowflake:myorg-acct", mapping: { E1: "asha", E2: "ravi", E3: "gone" } }, query));
  const by = Object.fromEntries(report.results.map((r) => [r.employeeId, r]));
  assert.deepEqual(by.E1.paths, ["User can sign in", "Role ANALYST", "Role PAYROLL_READ"]);
  assert.deepEqual([by.E2.decision, by.E2.notes], ["NO_ACCESS", ["User is disabled"]]);
  assert.equal(by.E3.decision, "NO_ACCESS");
  assert.equal(by.E4.decision, "UNKNOWN");
  assert.match(await executeRemoval({ action: "snowflake.disable_user", account: "ASHA" }, { snowflake: query }), /^disabled the user/);
  assert.equal(await disableSnowflakeUser("ASHA", query), "user was already disabled");
  assert.equal(await disableSnowflakeUser("NOBODY", query), "user no longer exists");
  await assert.rejects(disableSnowflakeUser('x" ; DROP USER y', query), /Invalid/);
  const again = await auditSnowflakeLeavers(scope, { source: "snowflake:myorg-acct", mapping: { E1: "asha" } }, query);
  assert.equal(again.results.find((r) => r.employeeId === "E1").decision, "NO_ACCESS");
  assert.equal(sf.users.length, 3, "nothing dropped");
});

test("Snowflake: classification on the relay across result partitions, masking policies as protection", async () => {
  const sf = snowflake();
  const query = snowflakeClient({ account: "myorg-acct", user: "complyos_reader", privateKey }, sf.send, env);
  const cls = validateClassification(await classifySnowflake(query, { source: "snowflake:myorg-acct", databases: ["HR"], sampleRows: 1000, seed: 5 }));
  const e = Object.fromEntries(cls.entries.map((x) => [x.location, x]));
  const emp = e["HR.PUBLIC.EMPLOYEES"];
  assert.equal(emp.volume.sampled, 30, "all three result partitions were read");
  assert.equal(Object.fromEntries(emp.columns.map((c) => [c.name, c.categories])).PAN_NO[0].tier, "high");
  assert.deepEqual(emp.protection.maskedColumns, ["EMAIL"]);
  assert.ok(emp.protection.unprotectedColumns.includes("PAN_NO"));
  assert.equal(e["HR.PUBLIC.PRODUCTS"].level, "none");
  const text = JSON.stringify(cls);
  for (const v of ["ABCPE0001F", "p1@mail.example"]) assert.ok(!text.includes(v), v + " must not leave the relay");
  assert.ok(sf.statements.some((s) => /ORDER BY HASH\(.+, \?\) LIMIT 1000$/.test(s)), "reproducible hash order with the seed bound");
});

test("Snowflake JWT format", () => {
  const jwt = keyPairJwt({ account: "myorg-acct.us-east-1", user: "reader", privateKey, now: 0 });
  const claims = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url"));
  assert.equal(claims.sub, "MYORG-ACCT.READER");
  assert.equal(claims.exp - claims.iat, 3540);
});
