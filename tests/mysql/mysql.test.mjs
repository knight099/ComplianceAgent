// Runs against a real MySQL 8 (COMPLYOS_TEST_MYSQL_URL, an administrator login on a disposable server).
import test from "node:test";
import assert from "node:assert/strict";
import mysql from "mysql2/promise";
import { mysqlQuery } from "../../connectors/mysql/connect.mjs";
import { auditMysqlLeavers, normalizeMapping } from "../../connectors/mysql/index.mjs";
import { classifyMysql } from "../../connectors/mysql/classify.mjs";
import { executeRemoval } from "../../connectors/remove-access.mjs";
import { validateLeaverReport } from "../../lib/leaver-access-contract.mjs";
import { validateClassification } from "../../lib/data-classification.mjs";

const url = process.env.COMPLYOS_TEST_MYSQL_URL;
const tls = { ssl: { rejectUnauthorized: false } };
const withUser = (user, password) => { const u = new URL(url); u.username = user; u.password = password; u.pathname = "/"; return u.href; };

test("MySQL: leavers' accounts and privileges, lock with re-check, classification on the relay", async (t) => {
  if (!url) throw Error("Provide COMPLYOS_TEST_MYSQL_URL");
  const admin = await mysql.createConnection({ uri: url, multipleStatements: true, ...tls });
  t.after(() => admin.end());
  await admin.query(`
    DROP DATABASE IF EXISTS payroll; CREATE DATABASE payroll;
    CREATE TABLE payroll.employees (id INT PRIMARY KEY, full_name VARCHAR(100), pan_no VARCHAR(20), email VARCHAR(100), salary DECIMAL(10,2), photo BLOB);
    CREATE TABLE payroll.products (id INT PRIMARY KEY, name VARCHAR(100), sku VARCHAR(20));
    CREATE TABLE payroll.employees_bak LIKE payroll.employees;
    DROP USER IF EXISTS 'asha'@'%', 'ravi'@'%', 'meera'@'%', 'reader'@'%', 'executor'@'%', 'payroll_ro';
    CREATE ROLE 'payroll_ro'; GRANT SELECT ON payroll.employees TO 'payroll_ro';
    CREATE USER 'asha'@'%' IDENTIFIED BY 'Asha-pw-1'; GRANT 'payroll_ro' TO 'asha'@'%';
    CREATE USER 'ravi'@'%' IDENTIFIED BY 'Ravi-pw-1'; GRANT SELECT ON payroll.* TO 'ravi'@'%';
    CREATE USER 'meera'@'%' IDENTIFIED BY 'Meera-pw-1' ACCOUNT LOCK;
    CREATE USER 'reader'@'%' IDENTIFIED BY 'Reader-pw-1'; GRANT SELECT ON mysql.user TO 'reader'@'%'; GRANT SELECT ON mysql.role_edges TO 'reader'@'%';
    GRANT SELECT ON mysql.db TO 'reader'@'%'; GRANT SELECT ON mysql.tables_priv TO 'reader'@'%'; GRANT SELECT ON mysql.columns_priv TO 'reader'@'%'; GRANT SELECT ON mysql.global_grants TO 'reader'@'%';
    GRANT SELECT ON payroll.* TO 'reader'@'%';
    CREATE USER 'executor'@'%' IDENTIFIED BY 'Exec-pw-1'; GRANT CREATE USER, CONNECTION_ADMIN, PROCESS ON *.* TO 'executor'@'%'; GRANT SELECT ON mysql.user TO 'executor'@'%';
    GRANT SELECT (full_name) ON payroll.employees TO 'ravi'@'%';`);
  const rows = [];
  for (let i = 1; i <= 40; i++) rows.push([i, "Person " + i, "ABCPE" + String(i).padStart(4, "0") + "F", `p${i}@mail.example`, 50000 + i]);
  await admin.query("INSERT INTO payroll.employees (id, full_name, pan_no, email, salary) VALUES ?", [rows]);
  await admin.query("INSERT INTO payroll.employees_bak SELECT * FROM payroll.employees");
  await admin.query("INSERT INTO payroll.products VALUES (1,'Widget','SKU-1'),(2,'Gadget','SKU-2')");

  // A session asha still has open, to prove the lock ends it.
  const ashaSession = await mysql.createConnection({ uri: withUser("asha", "Asha-pw-1"), ...tls });
  t.after(() => ashaSession.end().catch(() => {}));

  assert.throws(() => normalizeMapping({ E1: "asha@%", E2: "asha@%" }), /two employees/);
  assert.throws(() => normalizeMapping({ E1: "no-host" }), /user@host/);
  const scope = { source: "hr", hrObserved: new Date().toISOString(), employees: [
    { id: "E1", status: "terminated" }, { id: "E2", status: "terminated" }, { id: "E3", status: "terminated" }, { id: "E4", status: "terminated" }, { id: "E5", status: "active" }] };
  const mapping = { E1: "asha@%", E2: "ravi@%", E3: "meera@%", E4: "gone@%", E5: "reader@%" };
  const reader = await mysqlQuery(withUser("reader", "Reader-pw-1"), { readOnly: true });
  t.after(() => reader.end());
  let report = validateLeaverReport(await auditMysqlLeavers(scope, { source: "mysql:payroll", mapping }, reader.query));
  const by = Object.fromEntries(report.results.map((r) => [r.employeeId, r]));
  assert.deepEqual(report.coverage, { accounts: true, privileges: true, roles: true });
  assert.equal(by.E1.decision, "ACCESS_RETAINED");
  assert.ok(by.E1.paths.includes("SELECT on payroll.employees (through role payroll_ro@%)"), by.E1.paths.join("; "));
  assert.ok(by.E2.paths.includes("SELECT on schema payroll") && by.E2.paths.includes("SELECT on payroll.employees(full_name)"));
  assert.equal(by.E3.decision, "NO_ACCESS", "a locked account cannot sign in");
  assert.deepEqual(by.E3.notes, ["Account is locked"]);
  assert.equal(by.E4.decision, "NO_ACCESS", "no such account");
  assert.ok(!by.E5, "active people are not checked");

  // Executor (separate login): lock asha, end her session; the independent re-check shows no access.
  const exec = await mysqlQuery(withUser("executor", "Exec-pw-1"));
  t.after(() => exec.end());
  const detail = await executeRemoval({ action: "mysql.lock_account", account: "asha@%" }, { mysql: exec.query });
  assert.match(detail, /locked the account; ended 1 open session/);
  await assert.rejects(ashaSession.query("SELECT 1"), "the open session was ended");
  await assert.rejects(mysql.createConnection({ uri: withUser("asha", "Asha-pw-1"), ...tls }), /locked/i);
  assert.match(await executeRemoval({ action: "mysql.lock_account", account: "asha@%" }, { mysql: exec.query }), /already locked/);
  report = await auditMysqlLeavers(scope, { source: "mysql:payroll", mapping }, reader.query);
  assert.equal(report.results.find((r) => r.employeeId === "E1").decision, "NO_ACCESS");
  const [[{ n }]] = await admin.query("SELECT count(*) AS n FROM mysql.user WHERE User='asha'");
  assert.equal(Number(n), 1, "nothing is dropped");

  // A login that cannot read mysql.user gives unknown, never clean.
  await admin.query("DROP USER IF EXISTS 'weak'@'%'; CREATE USER 'weak'@'%' IDENTIFIED BY 'Weak-pw-1'");
  const weak = await mysqlQuery(withUser("weak", "Weak-pw-1"), { readOnly: true });
  t.after(() => weak.end());
  const blind = await auditMysqlLeavers(scope, { source: "mysql:payroll", mapping }, weak.query);
  assert.ok(blind.results.every((r) => r.decision === "UNKNOWN"));

  // Classification: values checked on the relay, only categories and counts in the report.
  const cls = validateClassification(await classifyMysql(reader.query, { source: "mysql:payroll", schemas: ["payroll"], sampleRows: 1000, seed: 7 }));
  const e = Object.fromEntries(cls.entries.map((x) => [x.location, x]));
  const cols = Object.fromEntries(e["payroll.employees"].columns.map((c) => [c.name, c.categories]));
  assert.equal(cols.pan_no[0].tier, "high");
  assert.deepEqual(e["payroll.employees"].volume.confirmed, { estimate: 40, low: 40, high: 40, exact: true });
  assert.equal(e["payroll.products"].level, "none");
  assert.deepEqual(e["payroll.employees"].protection.columnGrants, ["full_name"]);
  assert.ok(e["payroll.employees"].protection.unprotectedColumns.includes("pan_no"));
  assert.equal(cls.protection.connection.tls, true, "the relay connects over TLS");
  const text = JSON.stringify(cls);
  for (const v of ["ABCPE0001F", "p1@mail.example", "Person 1\""]) assert.ok(!text.includes(v), v + " must not leave the relay");
  const again = await classifyMysql(reader.query, { source: "mysql:payroll", schemas: ["payroll"], sampleRows: 10, seed: 7 });
  const twice = await classifyMysql(reader.query, { source: "mysql:payroll", schemas: ["payroll"], sampleRows: 10, seed: 7 });
  assert.deepEqual(again.entries.map((x) => x.volume), twice.entries.map((x) => x.volume), "same seed, same sample");
  await admin.query("DROP DATABASE payroll; DROP USER 'asha'@'%', 'ravi'@'%', 'meera'@'%', 'reader'@'%', 'executor'@'%', 'weak'@'%'; DROP ROLE 'payroll_ro'");
});
