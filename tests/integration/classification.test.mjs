import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { database, migrate, scopedQuery } from "../../lib/store.mjs";
import { classifyPostgres } from "../../connectors/postgres/classify.mjs";
import { classificationOverview, validateClassification } from "../../lib/data-classification.mjs";
import { signalStatus } from "../../lib/frameworks.mjs";
import { resetSigningKey } from "../../lib/report-signing.mjs";

test("PostgreSQL tables are classified on the relay without exporting values", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "cls-key-"));
  resetSigningKey();
  const pool = database();
  t.after(() => pool.end());
  await migrate();
  await pool.query(`DROP SCHEMA IF EXISTS shop CASCADE; CREATE SCHEMA shop;
    CREATE TABLE shop.customers(id int, customer_name text, contact text, pan_no text, notes text);
    CREATE TABLE shop.payroll(emp text, salary numeric);
    CREATE TABLE shop.products(id int, name text, sku text);
    INSERT INTO shop.customers SELECT g, 'Customer ' || g, 'user' || g || '@mail.example', 'ABCPE' || lpad(g::text, 4, '0') || 'F', 'called on ' || g FROM generate_series(1, 20) g;
    INSERT INTO shop.payroll SELECT 'E' || g, 50000 + g FROM generate_series(1, 5) g;
    INSERT INTO shop.products SELECT g, 'Widget ' || g, 'SKU-' || g FROM generate_series(1, 5) g;
    CREATE TABLE shop.tickets(id int, body text);
    INSERT INTO shop.tickets SELECT g, 'Printer jam on floor ' || g FROM generate_series(1, 400) g;
    UPDATE shop.tickets SET body = 'Customer Aadhaar 2341 2341 2346 attached' WHERE id = 377;
    CREATE TABLE shop.customers_bak AS SELECT * FROM shop.customers;
    ALTER TABLE shop.payroll ENABLE ROW LEVEL SECURITY;
    DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='cls_reader') THEN CREATE ROLE cls_reader; END IF; END $$;
    GRANT SELECT (id, customer_name) ON shop.customers TO cls_reader;`);
  const report = await classifyPostgres((sql, p) => pool.query(sql, p), { source: "shop-db", schemas: ["shop"], sampleRows: 50 });
  validateClassification(report);
  const by = Object.fromEntries(report.entries.map((e) => [e.location, e]));
  assert.equal(by["shop.customers"].level, "restricted");
  const cols = Object.fromEntries(by["shop.customers"].columns.map((c) => [c.name, c.categories]));
  assert.deepEqual(cols.contact.map((c) => [c.category, c.by]), [["email", "content"]], "an email column found by its values, not its name");
  assert.deepEqual(cols.pan_no.map((c) => [c.category, c.by]), [["pan", "name and content"]]);
  assert.equal(cols.pan_no[0].tier, "high", "PAN structure plus a column named pan_no is confirmed");
  assert.equal(cols.contact[0].tier, "medium", "valid e-mails in a column whose name does not say so need review");
  assert.equal(report.ruleset, "2026.12.3");
  assert.deepEqual(cols.customer_name.map((c) => c.category), ["person name"]);
  assert.equal(by["shop.payroll"].level, "financial");
  // Protection, beside the content: payroll has row-level security; customers' PAN column is in clear.
  assert.equal(by["shop.payroll"].protection.rowSecurity, true);
  assert.deepEqual(by["shop.payroll"].protection.unprotectedColumns, []);
  assert.deepEqual(by["shop.customers"].protection.columnGrants, ["customer_name"], "only sensitive columns with column grants are listed");
  assert.ok(by["shop.customers"].protection.unprotectedColumns.includes("pan_no"));
  assert.equal(report.protection.connection.tls, false, "the test connection is not encrypted, and the report says so");
  assert.equal(by["shop.products"].level, "none", "a product's name is not a person's name");
  // One Aadhaar number in 400 rows, deep in the table: the whole small table is sampled at random,
  // and a single checksum-valid value is reported even though it is far below the prevalence threshold.
  const all = await classifyPostgres((sql, p) => pool.query(sql, p), { source: "shop-db", schemas: ["shop"], sampleRows: 1000 });
  const tickets = all.entries.find((e) => e.location === "shop.tickets");
  assert.deepEqual(tickets.columns.find((c) => c.name === "body").categories.map((c) => [c.category, c.by, c.matches, c.sampled]),
    [["aadhaar", "rare content", 1, 400]]);
  assert.equal(tickets.columns[0].categories[0].tier, "high", "the word Aadhaar next to a Verhoeff-valid number");
  assert.deepEqual(tickets.volume.confirmed, { estimate: 1, low: 1, high: 1, exact: true }, "the whole table was read: exact count");

  // Volume on a larger table: 50,000 rows, every 10th holds a PAN. The sample-based estimate's
  // 95% interval must contain the true count (5,000), with an exact row count.
  await pool.query(`CREATE TABLE shop.kyc(id int, pan text, note text);
    INSERT INTO shop.kyc SELECT g, CASE WHEN g % 10 = 0 THEN 'ABCPE' || lpad((g % 10000)::text, 4, '0') || 'F' END, 'row ' || g
      FROM generate_series(1, 50000) g; ANALYZE shop.kyc;`);
  const big = (await classifyPostgres((sql, p) => pool.query(sql, p), { source: "shop-db", schemas: ["shop"], sampleRows: 1000, seed: 42 }))
    .entries.find((e) => e.location === "shop.kyc");
  const again = (await classifyPostgres((sql, p) => pool.query(sql, p), { source: "shop-db", schemas: ["shop"], sampleRows: 1000, seed: 42 }))
    .entries.find((e) => e.location === "shop.kyc");
  assert.deepEqual(again.volume, big.volume, "the same seed reproduces the same sample and numbers");
  assert.equal(big.sampling.method, "row sample");
  assert.equal(big.volume.rowCount, 50000);
  assert.equal(big.volume.rowCountExact, true);
  assert.equal(big.volume.unit, "rows with at least one identifier");
  const v = big.volume.confirmed;
  assert.ok(v.low <= 5000 && 5000 <= v.high, `interval ${v.low}-${v.high} must contain 5000 (estimate ${v.estimate})`);
  assert.ok(v.high - v.low < 2500, "the interval is usefully narrow");
  const pan = big.columns.find((c) => c.name === "pan").categories[0];
  assert.ok(pan.rows.low <= 5000 && 5000 <= pan.rows.high);
  assert.equal(tickets.level, "restricted");
  assert.deepEqual(tickets.sampling, { rows: 400, method: "random" });
  assert.equal(report.coverage.sampling, "random");
  const raw = JSON.stringify(report);
  for (const v of ["user3@mail.example", "ABCPE0003F", "Customer 3", "50003"]) assert.ok(!raw.includes(v), v + " must stay on the relay");
  assert.throws(() => validateClassification({ ...report, entries: [{ ...report.entries[0], samples: ["x"] }] }), /must not contain values/);

  // Stored and compared with the access reviews: payroll is sensitive but unreviewed.
  const org = "cls-org";
  await pool.query("INSERT INTO organizations VALUES ($1) ON CONFLICT DO NOTHING", [org]);
  await scopedQuery("assessment", org, "INSERT INTO data_classifications(organization_id,id,system,source,observed_at,submitted_by,report) VALUES ($1,$2,'postgres','shop-db',$3,'r',$4)",
    [org, createHash("sha256").update(JSON.stringify(all)).digest("hex"), all.observedAt, JSON.stringify(all)]);
  const review = { format: "complyos.access-review/v1", source: "shop-db", observedAt: new Date().toISOString(), rows: [{ employeeId: "E1", resource: ["shop", "customers"], outcome: "AS_EXPECTED" }] };
  await scopedQuery("assessment", org, "INSERT INTO access_reviews(organization_id,id,source,observed_at,submitted_by,report) VALUES ($1,$2,'shop-db',now(),'r',$3)",
    [org, "c".repeat(64), JSON.stringify(review)]);
  const [overview] = await classificationOverview(org);
  assert.deepEqual(overview.unreviewedSensitive, ["shop.customers_bak", "shop.payroll", "shop.tickets"], "a backup copy still needs an access review");
  // The backup copy is reported, but not counted in the headline numbers.
  assert.equal(overview.entries.find((e) => e.location === "shop.customers_bak").environment, "backup");
  assert.equal(overview.byEnvironment.backup, 1);
  assert.equal(overview.confirmed, overview.entries.filter((e) => e.environment === "production" && e.confidence === "confirmed").length);
  assert.ok(overview.entries.find((e) => e.location === "shop.customers_bak").confidence === "confirmed", "same data, confirmed, yet outside the headline");
  assert.equal(overview.entries.find((e) => e.location === "shop.customers").confidence, "confirmed");
  assert.equal(overview.entries.find((e) => e.location === "shop.payroll").confidence, "needs review", "named salary column, no validated values");
  assert.equal(overview.entries.find((e) => e.location === "shop.customers").reviewed, true);
  const signals = await signalStatus(org);
  assert.equal(signals["check:classification"].status, "gap");
  assert.match(signals["check:classification"].detail, /3 sensitive tables without an access review/);
  await pool.query("DROP SCHEMA shop CASCADE");
  resetSigningKey();
});
