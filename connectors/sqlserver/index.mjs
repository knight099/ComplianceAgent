// SQL Server leaver check: does a person who left still have a login that can sign in, and what
// can it reach? Read-only: VIEW ANY DEFINITION and CONNECT ANY DATABASE (to read each database's
// users, roles and permissions). Password hashes are never read.
//
// mapping: employee ID -> login name(s), e.g. "asha" or "CONTOSO\\asha". An enabled login is
// retained access; paths list server roles and permissions, and per database the user, its roles
// and explicit permissions. A disabled or missing login is no access; unreadable is unknown.
// Access through a Windows group is noted but not expanded (that needs Active Directory).
import { format, summarize } from "../../lib/leaver-access-contract.mjs";
import { bracket } from "./connect.mjs";

export function normalizeMapping(mapping) {
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) throw Error("Supply a JSON object mapping employee IDs to SQL Server logins");
  const out = {};
  const seen = new Set();
  for (const [employee, value] of Object.entries(mapping)) {
    const list = Array.isArray(value) ? value : [value];
    for (const l of list) {
      if (typeof l !== "string" || !/^[^\0\[\]]{1,128}$/.test(l)) throw Error("Invalid SQL Server login for " + employee);
      const k = l.toLowerCase();
      if (seen.has(k)) throw Error(l + " is mapped to two employees");
      seen.add(k);
    }
    if (!list.length) throw Error("Mapping for " + employee + " names no login");
    out[employee] = list;
  }
  return out;
}

export async function readSqlServerAccess(query) {
  const coverage = { logins: false, server: false, databases: false };
  const errors = [];
  const logins = new Map(); // lower(name) -> { name, disabled, sid }
  const paths = new Map(); // lower(name) -> [path]
  const add = (name, p) => paths.set(name.toLowerCase(), [...(paths.get(name.toLowerCase()) ?? []), p]);
  const step = async (name, work) => {
    try {
      await work();
      coverage[name] = true;
    } catch (e) {
      errors.push(`${name}: ${String(e.message).slice(0, 200)}`);
    }
  };
  await step("logins", async () => {
    for (const r of await query("SELECT name, is_disabled, CONVERT(varchar(200), sid, 1) AS sid, type FROM sys.server_principals WHERE type IN ('S','U','G','E','X')"))
      logins.set(r.name.toLowerCase(), { name: r.name, disabled: Boolean(r.is_disabled), sid: r.sid, type: r.type });
  });
  await step("server", async () => {
    for (const r of await query(`SELECT m.name AS member, r.name AS role FROM sys.server_role_members rm
      JOIN sys.server_principals r ON r.principal_id = rm.role_principal_id JOIN sys.server_principals m ON m.principal_id = rm.member_principal_id`))
      add(r.member, "Server role " + r.role);
    for (const r of await query(`SELECT p.name AS member, sp.permission_name AS perm, sp.state_desc AS state FROM sys.server_permissions sp
      JOIN sys.server_principals p ON p.principal_id = sp.grantee_principal_id WHERE sp.permission_name NOT IN ('CONNECT SQL','VIEW ANY DATABASE')`))
      if (r.state !== "DENY") add(r.member, "Server permission " + r.perm);
  });
  await step("databases", async () => {
    const dbs = await query("SELECT name FROM sys.databases WHERE state = 0 AND HAS_DBACCESS(name) = 1 AND name NOT IN ('tempdb','model')");
    const bySid = new Map([...logins.values()].map((l) => [l.sid, l.name]));
    for (const { name: db } of dbs) {
      const d = bracket(db);
      try {
        const users = await query(`SELECT principal_id, name, CONVERT(varchar(200), sid, 1) AS sid FROM ${d}.sys.database_principals WHERE type IN ('S','U','G','E','X') AND sid IS NOT NULL`);
        const owner = new Map();
        for (const u of users) {
          const login = bySid.get(u.sid);
          if (!login) continue;
          owner.set(u.principal_id, login);
          add(login, `User ${u.name} in database ${db}`);
        }
        for (const r of await query(`SELECT rm.member_principal_id AS member, r.name AS role FROM ${d}.sys.database_role_members rm JOIN ${d}.sys.database_principals r ON r.principal_id = rm.role_principal_id`))
          if (owner.has(r.member)) add(owner.get(r.member), `Role ${r.role} in database ${db}`);
        for (const r of await query(`SELECT p.grantee_principal_id AS member, p.permission_name AS perm, p.state_desc AS state, p.class_desc AS cls,
            OBJECT_SCHEMA_NAME(p.major_id, DB_ID(@p0)) AS s, OBJECT_NAME(p.major_id, DB_ID(@p0)) AS o
          FROM ${d}.sys.database_permissions p WHERE p.permission_name <> 'CONNECT'`, [db]))
          if (owner.has(r.member) && r.state !== "DENY")
            add(owner.get(r.member), r.perm + (r.cls === "OBJECT_OR_COLUMN" && r.o ? ` on ${db}.${r.s}.${r.o}` : r.cls === "SCHEMA" ? ` on a schema in ${db}` : ` on database ${db}`));
      } catch (e) {
        errors.push(`database ${db}: ${String(e.message).slice(0, 160)}`);
        coverage.databasesComplete = false;
      }
    }
    if (coverage.databasesComplete === undefined) coverage.databasesComplete = true;
  });
  return { coverage, errors, logins, paths };
}

export async function auditSqlServerLeavers(scope, { source, mapping }, query) {
  if (typeof source !== "string" || !/^sqlserver:[\w.:-]{1,190}$/.test(source)) throw Error("Set SQLSERVER_SOURCE to sqlserver:<name>");
  const map = normalizeMapping(mapping);
  const state = await readSqlServerAccess(query);
  const results = [];
  for (const employee of scope.employees.filter((e) => e.status === "terminated")) {
    const base = { employeeId: employee.id };
    if (!map[employee.id]) {
      results.push({ ...base, decision: "UNKNOWN", reason: "No reviewed SQL Server login mapping" });
      continue;
    }
    for (const name of map[employee.id]) {
      if (!state.coverage.logins) {
        results.push({ ...base, account: name, decision: "UNKNOWN", reason: "SQL Server logins could not be read" });
        continue;
      }
      const login = state.logins.get(name.toLowerCase());
      if (!login) {
        results.push({ ...base, account: name, decision: "NO_ACCESS", notes: ["No such login (access through a Windows group is not expanded)"] });
        continue;
      }
      if (login.disabled) {
        results.push({ ...base, account: login.name, decision: "NO_ACCESS", notes: ["Login is disabled"] });
        continue;
      }
      const p = ["Login can sign in", ...(state.paths.get(name.toLowerCase()) ?? [])];
      results.push({ ...base, account: login.name, decision: "ACCESS_RETAINED", paths: p.slice(0, 200) });
    }
  }
  return {
    format, system: "sqlserver", source, hrObserved: scope.hrObserved ?? null, observedAt: new Date().toISOString(),
    coverage: state.coverage, errors: state.errors.slice(0, 50), summary: summarize(results), results,
  };
}

// Executor: disable the login and end its sessions. Nothing is dropped. Needs ALTER ANY LOGIN and
// ALTER ANY CONNECTION (or processadmin).
export async function disableSqlServerLogin(account, query) {
  if (typeof account !== "string" || !/^[^\0\[\]]{1,128}$/.test(account)) throw Error("Invalid login");
  const found = await query("SELECT name, is_disabled FROM sys.server_principals WHERE name = @p0 AND type IN ('S','U','G','E','X')", [account]);
  if (!found.length) return "login no longer exists";
  const steps = [];
  if (!found[0].is_disabled) {
    await query(`ALTER LOGIN ${bracket(found[0].name)} DISABLE`);
    steps.push("disabled the login");
  } else steps.push("login was already disabled");
  let killed = 0;
  for (const s of await query("SELECT session_id FROM sys.dm_exec_sessions WHERE login_name = @p0 AND session_id <> @@SPID", [found[0].name])) {
    const id = Number(s.session_id);
    if (!Number.isInteger(id)) continue;
    try {
      await query(`KILL ${id}`);
      killed++;
    } catch {
      // The session ended on its own.
    }
  }
  steps.push(`ended ${killed} open session${killed === 1 ? "" : "s"}`);
  return steps.join("; ");
}
