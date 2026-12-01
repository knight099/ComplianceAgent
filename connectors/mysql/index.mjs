// MySQL leaver check: does a person who left still have a MySQL account that can sign in, and
// what can it read? Read-only: SELECT on mysql.user, mysql.db, mysql.tables_priv, mysql.columns_priv,
// mysql.role_edges and mysql.global_grants (privilege columns only; password hashes are never read).
//
// mapping: employee ID -> MySQL account(s), "user@host" or ["user@host", ...], reviewed by a person.
// An account that exists and is not locked is retained access (it can sign in); its paths list
// global, schema and table privileges, direct or through granted roles. A locked or missing
// account is no access. Anything unreadable is unknown, never clean.
import { format, summarize } from "../../lib/leaver-access-contract.mjs";

const ACCOUNT = /^([^@'"\\\s]{1,80})@([^@'"\\\s]{1,255})$/;
export function parseAccount(a) {
  const m = ACCOUNT.exec(String(a ?? ""));
  if (!m) throw Error("Invalid MySQL account (expected user@host): " + String(a).slice(0, 80));
  return { user: m[1], host: m[2] };
}
export const accountKey = ({ user, host }) => user + "@" + host;

export function normalizeMapping(mapping) {
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) throw Error("Supply a JSON object mapping employee IDs to MySQL accounts");
  const out = {};
  const seen = new Set();
  for (const [employee, value] of Object.entries(mapping)) {
    const list = (Array.isArray(value) ? value : [value]).map((a) => accountKey(parseAccount(a)));
    if (!list.length) throw Error("Mapping for " + employee + " names no MySQL account");
    for (const a of list) {
      if (seen.has(a)) throw Error(a + " is mapped to two employees");
      seen.add(a);
    }
    out[employee] = list;
  }
  return out;
}

const GLOBAL = ["Select_priv", "Insert_priv", "Update_priv", "Delete_priv", "Create_priv", "Drop_priv", "Reload_priv", "Shutdown_priv",
  "Process_priv", "File_priv", "Grant_priv", "References_priv", "Index_priv", "Alter_priv", "Show_db_priv", "Super_priv",
  "Create_tmp_table_priv", "Lock_tables_priv", "Execute_priv", "Repl_slave_priv", "Repl_client_priv", "Create_view_priv",
  "Show_view_priv", "Create_routine_priv", "Alter_routine_priv", "Create_user_priv", "Event_priv", "Trigger_priv"];
const SCHEMA = ["Select_priv", "Insert_priv", "Update_priv", "Delete_priv", "Create_priv", "Drop_priv", "Grant_priv", "References_priv",
  "Index_priv", "Alter_priv", "Create_tmp_table_priv", "Lock_tables_priv", "Create_view_priv", "Show_view_priv",
  "Create_routine_priv", "Alter_routine_priv", "Execute_priv", "Event_priv", "Trigger_priv"];

export async function readMysqlAccess(query) {
  const coverage = { accounts: false, privileges: false, roles: false };
  const errors = [];
  const accounts = new Map();
  const privileges = new Map(); // account -> [path]
  const roles = new Map(); // account -> [role account]
  const step = async (name, work) => {
    try {
      await work();
      coverage[name] = true;
    } catch (e) {
      errors.push(`${name}: ${e.code ?? "error"} ${String(e.sqlMessage ?? e.message).slice(0, 200)}`);
    }
  };
  await step("accounts", async () => {
    for (const r of await query("SELECT User AS user, Host AS host, account_locked AS locked FROM mysql.user"))
      accounts.set(r.user + "@" + r.host, { locked: String(r.locked).toUpperCase() === "Y" });
  });
  // Grant tables, not information_schema: a non-administrator sees only its own grants there.
  // Only privilege columns are selected; password hashes are never read.
  await step("privileges", async () => {
    const add = (user, host, path) => {
      const a = user + "@" + host;
      privileges.set(a, [...(privileges.get(a) ?? []), path]);
    };
    const name = (col) => col.replace(/_priv$/, "").replace(/_/g, " ").toUpperCase();
    for (const r of await query(`SELECT User AS user, Host AS host, ${GLOBAL.join(", ")} FROM mysql.user`))
      for (const col of GLOBAL) if (String(r[col]).toUpperCase() === "Y") add(r.user, r.host, "Global " + name(col));
    for (const r of await query(`SELECT User AS user, Host AS host, Db AS db, ${SCHEMA.join(", ")} FROM mysql.db`))
      for (const col of SCHEMA) if (String(r[col]).toUpperCase() === "Y") add(r.user, r.host, name(col) + " on schema " + r.db);
    for (const r of await query("SELECT User AS user, Host AS host, Db AS db, Table_name AS t, Table_priv AS p FROM mysql.tables_priv"))
      for (const p of String(r.p ?? "").split(",").filter(Boolean)) add(r.user, r.host, p.toUpperCase() + " on " + r.db + "." + r.t);
    for (const r of await query("SELECT User AS user, Host AS host, Db AS db, Table_name AS t, Column_name AS c, Column_priv AS p FROM mysql.columns_priv"))
      for (const p of String(r.p ?? "").split(",").filter(Boolean)) add(r.user, r.host, p.toUpperCase() + " on " + r.db + "." + r.t + "(" + r.c + ")");
    try {
      for (const r of await query("SELECT USER AS user, HOST AS host, PRIV AS p FROM mysql.global_grants")) add(r.user, r.host, "Global " + r.p);
    } catch (e) {
      if (e.code !== "ER_NO_SUCH_TABLE") throw e; // MySQL before 8.0 has no dynamic privileges
    }
  });
  await step("roles", async () => {
    for (const r of await query("SELECT FROM_USER AS fu, FROM_HOST AS fh, TO_USER AS tu, TO_HOST AS th FROM mysql.role_edges")) {
      const to = r.tu + "@" + r.th;
      roles.set(to, [...(roles.get(to) ?? []), r.fu + "@" + r.fh]);
    }
  });
  return { coverage, errors, accounts, privileges, roles };
}

// Paths for one account: its own privileges, then each granted role's (one level of nesting is
// followed recursively, with a guard against cycles).
export function pathsOf(account, { accounts, privileges, roles }) {
  const a = accounts.get(account);
  if (!a || a.locked) return [];
  const out = ["Account can sign in"];
  const seen = new Set([account]);
  const walk = (acct, via) => {
    for (const p of privileges.get(acct) ?? []) out.push(via ? p + " (through role " + via + ")" : p);
    for (const role of roles.get(acct) ?? []) {
      if (seen.has(role)) continue;
      seen.add(role);
      walk(role, role);
    }
  };
  walk(account, null);
  return out;
}

export async function auditMysqlLeavers(scope, { source, mapping }, query) {
  if (typeof source !== "string" || !/^mysql:[\w.:-]{1,190}$/.test(source)) throw Error("Set MYSQL_SOURCE to mysql:<name>, for example mysql:payroll");
  const map = normalizeMapping(mapping);
  const state = await readMysqlAccess(query);
  const results = [];
  for (const employee of scope.employees.filter((e) => e.status === "terminated")) {
    const base = { employeeId: employee.id };
    const mapped = map[employee.id];
    if (!mapped) {
      results.push({ ...base, decision: "UNKNOWN", reason: "No reviewed MySQL account mapping" });
      continue;
    }
    for (const account of mapped) {
      if (!state.coverage.accounts) {
        results.push({ ...base, account, decision: "UNKNOWN", reason: "MySQL accounts could not be read" });
        continue;
      }
      const paths = pathsOf(account, state);
      if (paths.length) results.push({ ...base, account, decision: "ACCESS_RETAINED", paths: paths.slice(0, 200) });
      else results.push({ ...base, account, decision: "NO_ACCESS", ...(state.accounts.get(account)?.locked ? { notes: ["Account is locked"] } : {}) });
    }
  }
  return {
    format, system: "mysql", source, hrObserved: scope.hrObserved ?? null, observedAt: new Date().toISOString(),
    coverage: state.coverage, errors: state.errors.slice(0, 50), summary: summarize(results), results,
  };
}

// Executor: lock the account and end its open sessions. Nothing is dropped, so the account can be
// unlocked if the removal was wrong. Needs CREATE USER (for ALTER USER) and CONNECTION_ADMIN.
export async function lockMysqlAccount(account, query) {
  const { user, host } = parseAccount(account);
  const steps = [];
  const exists = await query("SELECT account_locked AS locked FROM mysql.user WHERE User=? AND Host=?", [user, host]);
  if (!exists.length) return "account no longer exists";
  if (String(exists[0].locked).toUpperCase() !== "Y") {
    await query("ALTER USER ?@? ACCOUNT LOCK", [user, host]);
    steps.push("locked the account");
  } else steps.push("account was already locked");
  // Sessions opened before the lock stay connected until killed. PROCESSLIST shows the user only,
  // so sessions of the same user name from other hosts are left alone unless the host matches.
  const sessions = await query("SELECT ID AS id, HOST AS host FROM information_schema.PROCESSLIST WHERE USER=?", [user]);
  let killed = 0;
  for (const s of sessions) {
    const from = String(s.host ?? "").replace(/:\d+$/, "");
    if (host !== "%" && host !== from) continue;
    try {
      await query("KILL ?", [Number(s.id)]);
      killed++;
    } catch {
      // The session ended on its own.
    }
  }
  steps.push(`ended ${killed} open session${killed === 1 ? "" : "s"}`);
  return steps.join("; ");
}
