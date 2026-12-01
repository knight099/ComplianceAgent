// Read-only classification of SQL Server tables, the same rules as PostgreSQL and MySQL. Values are
// sampled and checked on the relay; only categories and counts are reported. Protection is read
// from the catalog: connection encryption, Transparent Data Encryption, Always Encrypted columns,
// Dynamic Data Masking, row-level security policies, and column-level grants.
import { contentCategories, contentMap, estimateRows, format, levelFor, nameCategories, RULESET_VERSION } from "../../lib/classifier.mjs";
import { detect } from "../../lib/agent/privacy-guard.mjs";
import { bracket } from "./connect.mjs";

const textual = /^(char|varchar|nchar|nvarchar|text|ntext|int|bigint|decimal|numeric|uniqueidentifier|xml)$/i;
const binary = /^(binary|varbinary|image)$/i;

export async function classifySqlServer(query, { source, databases, sampleRows = 100, maxTables = 500, seed = Math.floor(Math.random() * 2147483646) + 1 }) {
  if (typeof source !== "string" || !/^sqlserver:[\w.:-]{1,190}$/.test(source)) throw Error("Set SQLSERVER_SOURCE to sqlserver:<name>");
  if (!Array.isArray(databases) || !databases.length) throw Error("List the databases to classify");
  const errors = [];
  let tls = null;
  try {
    tls = (await query("SELECT encrypt_option FROM sys.dm_exec_connections WHERE session_id = @@SPID"))[0]?.encrypt_option === "TRUE";
  } catch (e) {
    errors.push("connection encryption could not be read");
  }
  const entries = [];
  const tde = {};
  let sampled = 0, seen = 0, truncated = false;
  for (const db of databases) {
    const d = bracket(db);
    try {
      tde[db] = (await query("SELECT encryption_state FROM sys.dm_database_encryption_keys WHERE database_id = DB_ID(@p0)", [db]))[0]?.encryption_state === 3;
    } catch {
      tde[db] = null;
    }
    let cols;
    try {
      cols = await query(`SELECT s.name AS s, t.name AS t, c.name AS c, ty.name AS type, c.encryption_type AS enc,
          CAST(c.is_masked AS int) AS masked, t.object_id AS oid,
          (SELECT SUM(p.rows) FROM ${d}.sys.partitions p WHERE p.object_id = t.object_id AND p.index_id IN (0,1)) AS est,
          CASE WHEN EXISTS (SELECT 1 FROM ${d}.sys.security_predicates sp JOIN ${d}.sys.security_policies pol ON pol.object_id = sp.object_id
            WHERE sp.target_object_id = t.object_id AND pol.is_enabled = 1) THEN 1 ELSE 0 END AS rls,
          CASE WHEN EXISTS (SELECT 1 FROM ${d}.sys.database_permissions dp WHERE dp.major_id = t.object_id AND dp.minor_id = c.column_id) THEN 1 ELSE 0 END AS colgrant
        FROM ${d}.sys.tables t JOIN ${d}.sys.schemas s ON s.schema_id = t.schema_id JOIN ${d}.sys.columns c ON c.object_id = t.object_id
        JOIN ${d}.sys.types ty ON ty.user_type_id = c.user_type_id
        WHERE t.is_ms_shipped = 0 ORDER BY s.name, t.name, c.column_id`);
    } catch (e) {
      errors.push(`database ${db}: could not read columns (${String(e.message).slice(0, 120)})`);
      continue;
    }
    const tables = new Map();
    for (const c of cols) {
      const key = db + "." + c.s + "." + c.t;
      if (!tables.has(key)) tables.set(key, { db, schema: c.s, table: c.t, rowsEstimate: Number(c.est ?? 0), rls: Boolean(c.rls), columns: [] });
      tables.get(key).columns.push({ name: c.c, type: c.type, alwaysEncrypted: c.enc !== null && c.enc !== undefined, masked: Boolean(c.masked), grant: Boolean(c.colgrant) });
    }
    for (const t of tables.values()) {
      if (++seen > maxTables) {
        truncated = true;
        break;
      }
      const from = `${d}.${bracket(t.schema)}.${bracket(t.table)}`;
      const text = t.columns.filter((c) => textual.test(c.type) && !c.alwaysEncrypted);
      let rows = null;
      if (sampleRows > 0 && text.length) {
        try {
          // Reproducible order: a checksum of the row's values and the seed.
          const list = text.map((c) => `CAST(${bracket(c.name)} AS nvarchar(4000)) AS ${bracket(c.name)}`).join(", ");
          rows = await query(`SELECT TOP (@p1) ${list} FROM ${from} ORDER BY CHECKSUM(@p0, ${text.map((c) => `CAST(${bracket(c.name)} AS nvarchar(4000))`).join(", ")})`, [seed, sampleRows]);
          sampled++;
        } catch (e) {
          errors.push(`${db}.${t.schema}.${t.table}: could not sample (${String(e.message).slice(0, 80)})`);
        }
      }
      let rowCount = t.rowsEstimate, rowCountExact = false;
      if (rows && t.rowsEstimate <= 1_000_000) {
        try {
          rowCount = Number((await query(`SELECT COUNT_BIG(*) AS n FROM ${from}`))[0].n);
          rowCountExact = true;
        } catch {
          errors.push(`${db}.${t.schema}.${t.table}: could not count rows`);
        }
      }
      const columns = [];
      for (const col of t.columns) {
        const found = nameCategories(col.name).map((category) => ({ category, by: "name" }));
        if (rows && text.includes(col)) {
          for (const m of contentCategories(rows.map((r) => r[col.name]), { context: col.name })) {
            const how = m.prevalent ? "content" : "rare content";
            const detail = { ratio: m.ratio, matches: m.matches, sampled: m.sampled, confidence: m.confidence, tier: m.tier, rows: estimateRows(m.matches, rows.length, rowCount) };
            const existing = found.find((f) => f.category === m.category);
            if (existing) Object.assign(existing, { by: "name and " + how }, detail);
            else found.push({ category: m.category, by: how, ...detail });
          }
        }
        if (found.length) columns.push({ name: col.name, categories: found });
      }
      const categories = [...new Set(columns.flatMap((c) => c.categories.map((x) => x.category)))];
      let volume;
      if (rows) {
        let any = 0, confirmed = 0;
        for (const row of rows) {
          let rowAny = false, rowHigh = false;
          for (const col of text) {
            const v = row[col.name];
            if (v === null || v === undefined || v === "") continue;
            for (const [name, tiers] of Object.entries(detect(String(v).slice(0, 2000), { context: col.name }))) {
              if (!contentMap[name]) continue;
              if (tiers.high) rowHigh = true;
              if (tiers.high || tiers.medium) rowAny = true;
            }
          }
          if (rowAny) any++;
          if (rowHigh) confirmed++;
        }
        volume = { unit: "rows with at least one identifier", rowCount, rowCountExact, sampled: rows.length,
          candidates: estimateRows(any, rows.length, rowCount), confirmed: estimateRows(confirmed, rows.length, rowCount) };
      }
      const sensitive = new Set(columns.map((c) => c.name));
      const pick = (f) => t.columns.filter((c) => sensitive.has(c.name) && f(c)).map((c) => c.name);
      const masked = pick((c) => c.masked), grants = pick((c) => c.grant), encrypted = pick((c) => c.alwaysEncrypted || binary.test(c.type));
      entries.push({
        kind: "table", location: `${db}.${t.schema}.${t.table}`, rowsEstimate: t.rowsEstimate, level: levelFor(categories), categories, columns,
        allColumns: t.columns.slice(0, 200).map((c) => ({ name: c.name, type: c.type })),
        protection: { rowSecurity: t.rls, maskedColumns: masked, columnGrants: grants, binaryColumns: encrypted, transparentEncryption: tde[db],
          unprotectedColumns: t.rls ? [] : [...sensitive].filter((c) => !masked.includes(c) && !grants.includes(c) && !encrypted.includes(c)) },
        ...(rows ? { sampling: { rows: rows.length, method: "checksum order" }, volume } : {}),
      });
    }
  }
  return {
    format, system: "sqlserver", source, observedAt: new Date().toISOString(), ruleset: RULESET_VERSION,
    protection: { connection: { tls, serverSsl: null }, transparentEncryption: tde },
    coverage: { complete: !truncated && errors.length === 0, sampled: sampleRows > 0, sampling: sampleRows > 0 ? "checksum order" : "names only", sampleRows, seed, tables: entries.length, tablesSampled: sampled },
    errors: errors.slice(0, 50), entries,
  };
}
