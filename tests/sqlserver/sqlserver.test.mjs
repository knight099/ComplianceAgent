// Runs against a real SQL Server (COMPLYOS_TEST_SQLSERVER_URL, the sa login on a disposable server).
import test from "node:test";
import assert from "node:assert/strict";
import { sqlserverQuery } from "../../connectors/sqlserver/connect.mjs";
import { auditSqlServerLeavers, normalizeMapping } from "../../connectors/sqlserver/index.mjs";
import { classifySqlServer } from "../../connectors/sqlserver/classify.mjs";
import { executeRemoval } from "../../connectors/remove-access.mjs";
import { validateLeaverReport } from "../../lib/leaver-access-contract.mjs";
import { validateClassification } from "../../lib/data-classification.mjs";

const url = process.env.COMPLYOS_TEST_SQLSERVER_URL;
const as = (user, password, db = "master") => { const u = new URL(url); u.username = user; u.password = password; u.pathname = "/" + db; return u.href; };

test("SQL Server: leavers' logins and permissions, disable with re-check, classification on the relay", async (t) => {
  if (!url) throw Error("Provide COMPLYOS_TEST_SQLSERVER_URL");
  const sa = await sqlserverQuery(url);
  t.after(() => sa.end());
  const run = async (batch) => { for (const s of batch.split(/;\s*\n/).map((x) => x.trim()).filter(Boolean)) await sa.query(s); };
  await run(`IF DB_ID('Payroll') IS NOT NULL BEGIN ALTER DATABASE Payroll SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE Payroll END;
    CREATE DATABASE Payroll;
    IF SUSER_ID('asha') IS NOT NULL DROP LOGIN asha;
    IF SUSER_ID('ravi') IS NOT NULL DROP LOGIN ravi;
    IF SUSER_ID('meera') IS NOT NULL DROP LOGIN meera;
    IF SUSER_ID('complyos_reader') IS NOT NULL DROP LOGIN complyos_reader;
    IF SUSER_ID('complyos_exec') IS NOT NULL DROP LOGIN complyos_exec;
    CREATE LOGIN asha WITH PASSWORD = 'Kx7-Plum-9921';
    CREATE LOGIN ravi WITH PASSWORD = 'Qz4-Fern-3310';
    CREATE LOGIN meera WITH PASSWORD = 'Wv8-Opal-5527';
    ALTER LOGIN meera DISABLE;
    ALTER SERVER ROLE bulkadmin ADD MEMBER ravi;
    CREATE LOGIN complyos_reader WITH PASSWORD = 'Hj2-Teal-8804';
    GRANT VIEW ANY DEFINITION TO complyos_reader;
    GRANT CONNECT ANY DATABASE TO complyos_reader;
    GRANT VIEW SERVER STATE TO complyos_reader;
    CREATE LOGIN complyos_exec WITH PASSWORD = 'Bn6-Sage-1192';
    GRANT ALTER ANY LOGIN TO complyos_exec;
    GRANT ALTER ANY CONNECTION TO complyos_exec;
    GRANT VIEW SERVER STATE TO complyos_exec`);
  const pay = await sqlserverQuery(as("sa", new URL(url).password, "Payroll"));
  t.after(() => pay.end());
  for (const s of [
    "CREATE TABLE dbo.Employees (Id int PRIMARY KEY, FullName nvarchar(100), pan_no varchar(20), Email varchar(100), Salary decimal(10,2), Secret varbinary(64))",
    "CREATE TABLE dbo.Products (Id int PRIMARY KEY, Name nvarchar(100), Sku varchar(20))",
    "CREATE USER asha FOR LOGIN asha", "ALTER ROLE db_datareader ADD MEMBER asha",
    "CREATE USER ravi FOR LOGIN ravi", "GRANT SELECT ON dbo.Employees TO ravi", "CREATE USER hr_view WITHOUT LOGIN", "GRANT SELECT ON dbo.Employees (FullName) TO hr_view",
    "CREATE USER complyos_reader FOR LOGIN complyos_reader", "ALTER ROLE db_datareader ADD MEMBER complyos_reader",
    "ALTER TABLE dbo.Employees ALTER COLUMN Email ADD MASKED WITH (FUNCTION = 'email()')",
  ]) await pay.query(s);
  const values = Array.from({ length: 30 }, (_, i) => `(${i + 1}, N'Person ${i + 1}', 'ABCPE${String(i + 1).padStart(4, "0")}F', 'p${i + 1}@mail.example', ${50000 + i})`).join(",");
  await pay.query(`INSERT INTO dbo.Employees (Id, FullName, pan_no, Email, Salary) VALUES ${values}`);
  await pay.query("INSERT INTO dbo.Products VALUES (1, N'Widget', 'SKU-1')");

  // asha has a session open, to prove the disable ends it.
  const ashaSession = await sqlserverQuery(as("asha", "Kx7-Plum-9921", "Payroll"));
  t.after(() => ashaSession.end().catch(() => {}));
  await ashaSession.query("SELECT 1");

  assert.throws(() => normalizeMapping({ E1: "asha", E2: "ASHA" }), /two employees/);
  const scope = { source: "hr", hrObserved: new Date().toISOString(), employees: [
    { id: "E1", status: "terminated" }, { id: "E2", status: "terminated" }, { id: "E3", status: "terminated" }, { id: "E4", status: "terminated" }, { id: "E5", status: "active" }] };
  const mapping = { E1: "asha", E2: "ravi", E3: "meera", E4: "gone", E5: "complyos_reader" };
  const reader = await sqlserverQuery(as("complyos_reader", "Hj2-Teal-8804"));
  t.after(() => reader.end());
  let report = validateLeaverReport(await auditSqlServerLeavers(scope, { source: "sqlserver:payroll", mapping }, reader.query));
  const by = Object.fromEntries(report.results.map((r) => [r.employeeId, r]));
  assert.equal(report.coverage.logins && report.coverage.server && report.coverage.databases, true);
  assert.equal(by.E1.decision, "ACCESS_RETAINED");
  assert.ok(by.E1.paths.includes("Role db_datareader in database Payroll"), by.E1.paths.join("; "));
  assert.ok(by.E2.paths.includes("Server role bulkadmin"));
  assert.ok(by.E2.paths.includes("SELECT on Payroll.dbo.Employees"), by.E2.paths.join("; "));
  assert.equal(by.E3.decision, "NO_ACCESS");
  assert.deepEqual(by.E3.notes, ["Login is disabled"]);
  assert.equal(by.E4.decision, "NO_ACCESS");

  // Executor (its own login): disable asha and end her session; the re-check shows no access.
  const exec = await sqlserverQuery(as("complyos_exec", "Bn6-Sage-1192"));
  t.after(() => exec.end());
  assert.match(await executeRemoval({ action: "sqlserver.disable_login", account: "asha" }, { sqlserver: exec.query }), /disabled the login; ended 1 open session/);
  await assert.rejects(ashaSession.query("SELECT 1"));
  await assert.rejects(sqlserverQuery(as("asha", "Kx7-Plum-9921")));
  assert.match(await executeRemoval({ action: "sqlserver.disable_login", account: "asha" }, { sqlserver: exec.query }), /already disabled/);
  report = await auditSqlServerLeavers(scope, { source: "sqlserver:payroll", mapping }, reader.query);
  assert.equal(report.results.find((r) => r.employeeId === "E1").decision, "NO_ACCESS");
  assert.equal((await sa.query("SELECT count(*) AS n FROM sys.server_principals WHERE name='asha'"))[0].n, 1, "nothing is dropped");

  // Classification: values checked on the relay; protection from the catalog.
  const cls = validateClassification(await classifySqlServer(reader.query, { source: "sqlserver:payroll", databases: ["Payroll"], sampleRows: 1000, seed: 3 }));
  const e = Object.fromEntries(cls.entries.map((x) => [x.location, x]));
  const emp = e["Payroll.dbo.Employees"];
  assert.equal(Object.fromEntries(emp.columns.map((c) => [c.name, c.categories])).pan_no[0].tier, "high");
  assert.deepEqual(emp.volume.confirmed, { estimate: 30, low: 30, high: 30, exact: true });
  assert.deepEqual(emp.protection.maskedColumns, ["Email"]);
  assert.deepEqual(emp.protection.columnGrants, ["FullName"]);
  assert.ok(emp.protection.unprotectedColumns.includes("pan_no"));
  assert.equal(e["Payroll.dbo.Products"].level, "none");
  assert.equal(cls.protection.connection.tls, true);
  const text = JSON.stringify(cls);
  for (const v of ["ABCPE0001F", "p1@mail.example"]) assert.ok(!text.includes(v), v + " must not leave the relay");
  const a = await classifySqlServer(reader.query, { source: "sqlserver:payroll", databases: ["Payroll"], sampleRows: 7, seed: 9 });
  const b = await classifySqlServer(reader.query, { source: "sqlserver:payroll", databases: ["Payroll"], sampleRows: 7, seed: 9 });
  assert.deepEqual(a.entries.map((x) => x.volume), b.entries.map((x) => x.volume), "same seed, same sample");
});
