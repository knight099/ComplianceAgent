// Snowflake: leavers whose users can still sign in (with the roles granted to them), disabling
// users, and classification of tables on the relay. Read-only role for the check: a role with
// MANAGE GRANTS (to SHOW USERS and SHOW GRANTS for every user) and USAGE/SELECT on the databases to
// classify. The executor role needs OWNERSHIP or MODIFY on users (usually USERADMIN).
import { format, summarize } from "../../lib/leaver-access-contract.mjs";
import { format as classificationFormat, RULESET_VERSION } from "../../lib/classifier.mjs";
import { classifyTable } from "../../lib/classify-table.mjs";
import { quoteIdent } from "./api.mjs";

const USER = /^[A-Za-z0-9_.@$-]{1,255}$/;
export function normalizeMapping(mapping) {
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) throw Error("Supply a JSON object mapping employee IDs to Snowflake user names");
  const out = {};
  const seen = new Set();
  for (const [employee, value] of Object.entries(mapping)) {
    const list = (Array.isArray(value) ? value : [value]).map((u) => {
      if (typeof u !== "string" || !USER.test(u)) throw Error("Invalid Snowflake user for " + employee);
      return u.toUpperCase();
    });
    for (const u of list) {
      if (seen.has(u)) throw Error(u + " is mapped to two employees");
      seen.add(u);
    }
    out[employee] = list;
  }
  return out;
}

const yes = (v) => v === true || String(v).toLowerCase() === "true";

export async function auditSnowflakeLeavers(scope, { source, mapping }, query) {
  if (typeof source !== "string" || !/^snowflake:[\w.-]{1,190}$/.test(source)) throw Error("Set SNOWFLAKE_SOURCE to snowflake:<account>");
  const map = normalizeMapping(mapping);
  const coverage = { users: false, grants: false };
  const errors = [];
  const users = new Map();
  try {
    for (const u of await query("SHOW USERS")) users.set(String(u.name).toUpperCase(), { disabled: yes(u.disabled), lockedUntil: u.locked_until_time ?? null, defaultRole: u.default_role ?? null });
    coverage.users = true;
  } catch (e) {
    errors.push("users: " + e.message);
  }
  let grantsOk = true;
  const results = [];
  for (const employee of scope.employees.filter((e) => e.status === "terminated")) {
    const base = { employeeId: employee.id };
    if (!map[employee.id]) {
      results.push({ ...base, decision: "UNKNOWN", reason: "No reviewed Snowflake user mapping" });
      continue;
    }
    for (const name of map[employee.id]) {
      if (!coverage.users) {
        results.push({ ...base, account: name, decision: "UNKNOWN", reason: "Snowflake users could not be read" });
        continue;
      }
      const u = users.get(name);
      if (!u) {
        results.push({ ...base, account: name, decision: "NO_ACCESS", notes: ["No such user"] });
        continue;
      }
      if (u.disabled) {
        results.push({ ...base, account: name, decision: "NO_ACCESS", notes: ["User is disabled"] });
        continue;
      }
      const paths = ["User can sign in"];
      try {
        for (const g of await query(`SHOW GRANTS TO USER ${quoteIdent(name)}`)) paths.push("Role " + g.role);
      } catch (e) {
        grantsOk = false;
        errors.push("grants for one user: " + e.message);
      }
      results.push({ ...base, account: name, decision: "ACCESS_RETAINED", paths: paths.slice(0, 200) });
    }
  }
  coverage.grants = coverage.users && grantsOk;
  return { format, system: "snowflake", source, hrObserved: scope.hrObserved ?? null, observedAt: new Date().toISOString(),
    coverage, errors: errors.slice(0, 50), summary: summarize(results), results };
}

// Executor: disable the user. Snowflake aborts the user's running queries and blocks new sign-ins.
// Nothing is dropped; ALTER USER ... SET DISABLED = FALSE reverses it.
export async function disableSnowflakeUser(account, query) {
  if (typeof account !== "string" || !USER.test(account)) throw Error("Invalid Snowflake user");
  const found = (await query("SHOW USERS LIKE ?", [account])).filter((u) => String(u.name).toUpperCase() === account.toUpperCase());
  if (!found.length) return "user no longer exists";
  if (yes(found[0].disabled)) return "user was already disabled";
  await query(`ALTER USER ${quoteIdent(found[0].name)} SET DISABLED = TRUE`);
  return "disabled the user (running queries aborted, sign-in blocked)";
}

const textual = /^(TEXT|VARCHAR|STRING|CHAR|NUMBER|VARIANT)$/i;

export async function classifySnowflake(query, { source, databases, schemas = null, sampleRows = 100, maxTables = 500, seed = Math.floor(Math.random() * 2147483646) + 1 }) {
  if (typeof source !== "string" || !/^snowflake:[\w.-]{1,190}$/.test(source)) throw Error("Set SNOWFLAKE_SOURCE to snowflake:<account>");
  if (!Array.isArray(databases) || !databases.length || !databases.every((d) => /^[A-Za-z0-9_$]{1,255}$/.test(d))) throw Error("List the databases to classify");
  const errors = [];
  const entries = [];
  let seen = 0, sampled = 0, truncated = false;
  for (const db of databases) {
    let cols;
    try {
      cols = await query(`SELECT c.TABLE_SCHEMA AS s, c.TABLE_NAME AS t, c.COLUMN_NAME AS c, c.DATA_TYPE AS type, t.ROW_COUNT AS est
        FROM ${quoteIdent(db)}.INFORMATION_SCHEMA.COLUMNS c JOIN ${quoteIdent(db)}.INFORMATION_SCHEMA.TABLES t
          ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
        WHERE t.TABLE_TYPE = 'BASE TABLE' AND c.TABLE_SCHEMA <> 'INFORMATION_SCHEMA' ORDER BY 1, 2, c.ORDINAL_POSITION`);
    } catch (e) {
      errors.push(`database ${db}: ${e.message}`);
      continue;
    }
    // Masking policies on columns (read through ACCOUNT_USAGE when the role can; otherwise unknown).
    const masked = new Set();
    let maskingKnown = true;
    try {
      for (const r of await query(`SELECT REF_SCHEMA_NAME AS s, REF_ENTITY_NAME AS t, REF_COLUMN_NAME AS c FROM SNOWFLAKE.ACCOUNT_USAGE.POLICY_REFERENCES
        WHERE POLICY_KIND = 'MASKING_POLICY' AND REF_DATABASE_NAME = ?`, [db])) masked.add(`${r.s}.${r.t}.${r.c}`);
    } catch {
      maskingKnown = false;
    }
    const tables = new Map();
    for (const c of cols) {
      if (schemas && !schemas.includes(c.s)) continue;
      const key = c.s + "." + c.t;
      if (!tables.has(key)) tables.set(key, { schema: c.s, table: c.t, rowsEstimate: Number(c.est ?? 0), columns: [] });
      tables.get(key).columns.push({ name: c.c, type: c.type });
    }
    for (const t of tables.values()) {
      if (++seen > maxTables) {
        truncated = true;
        break;
      }
      const from = `${quoteIdent(db)}.${quoteIdent(t.schema)}.${quoteIdent(t.table)}`;
      const text = t.columns.filter((c) => textual.test(c.type));
      let rows = null;
      if (sampleRows > 0 && text.length) {
        try {
          // Reproducible: order by a hash of the row and the seed.
          const list = text.map((c) => `TO_VARCHAR(${quoteIdent(c.name)}) AS ${quoteIdent(c.name)}`).join(", ");
          rows = (await query(`SELECT ${list} FROM ${from} ORDER BY HASH(${text.map((c) => quoteIdent(c.name)).join(", ")}, ?) LIMIT ${Math.max(1, Math.trunc(sampleRows))}`, [seed]))
            .map((r) => Object.fromEntries(text.map((c) => [c.name, r[c.name.toLowerCase()]])));
          sampled++;
        } catch (e) {
          errors.push(`${db}.${t.schema}.${t.table}: could not sample (${e.message.slice(0, 80)})`);
        }
      }
      const result = classifyTable({ columns: t.columns, text, rows, rowCount: t.rowsEstimate });
      const sensitive = result.columns.map((c) => c.name);
      const m = sensitive.filter((c) => masked.has(`${t.schema}.${t.table}.${c}`));
      entries.push({
        kind: "table", location: `${db}.${t.schema}.${t.table}`, rowsEstimate: t.rowsEstimate, level: result.level, categories: result.categories, columns: result.columns,
        allColumns: t.columns.slice(0, 200).map((c) => ({ name: c.name, type: c.type })),
        protection: { rowSecurity: false, maskedColumns: m, columnGrants: [], binaryColumns: [], maskingKnown,
          unprotectedColumns: maskingKnown ? sensitive.filter((c) => !m.includes(c)) : [] },
        ...(rows ? { sampling: { rows: rows.length, method: "hash order" }, volume: result.volume } : {}),
      });
    }
  }
  return {
    format: classificationFormat, system: "snowflake", source, observedAt: new Date().toISOString(), ruleset: RULESET_VERSION,
    protection: { connection: { tls: true, serverSsl: "HTTPS (SQL API)" } },
    coverage: { complete: !truncated && errors.length === 0, sampled: sampleRows > 0, sampling: sampleRows > 0 ? "hash order" : "names only", sampleRows, seed, tables: entries.length, tablesSampled: sampled },
    errors: errors.slice(0, 50), entries,
  };
}
