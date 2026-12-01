// Read-only classification of MySQL tables, the same rules as PostgreSQL (connectors/postgres/classify.mjs):
// column names always; with sampling on, a reproducible random sample per table checked on the relay.
// Only categories, match counts and estimates are reported, never values. Protection (TLS, column
// grants, binary columns) is read from information_schema.
import { contentCategories, contentMap, estimateRows, format, levelFor, nameCategories, RULESET_VERSION } from "../../lib/classifier.mjs";
import { detect } from "../../lib/agent/privacy-guard.mjs";

const ident = (s) => "`" + String(s).replace(/`/g, "``") + "`";
const textual = /^(char|varchar|tinytext|text|mediumtext|longtext|json|enum|set|int|bigint|decimal)$/i;
const binary = /^(binary|varbinary|tinyblob|blob|mediumblob|longblob)$/i;

export async function classifyMysql(query, { source, schemas, sampleRows = 100, maxTables = 500, seed = Math.floor(Math.random() * 2147483646) + 1 }) {
  if (typeof source !== "string" || !/^mysql:[\w.:-]{1,190}$/.test(source)) throw Error("Set MYSQL_SOURCE to mysql:<name>");
  if (!Array.isArray(schemas) || !schemas.length) throw Error("List the schemas (databases) to classify");
  const errors = [];
  let tls = null, secure = null;
  try {
    const [cipher] = await query("SHOW SESSION STATUS LIKE 'Ssl_cipher'");
    tls = Boolean(cipher?.Value);
    const [req] = await query("SHOW GLOBAL VARIABLES LIKE 'require_secure_transport'");
    secure = req?.Value ?? null;
  } catch (e) {
    errors.push(`connection encryption could not be read (${e.code ?? "error"})`);
  }
  const cols = await query(
    `SELECT c.TABLE_SCHEMA AS s, c.TABLE_NAME AS t, c.COLUMN_NAME AS c, c.DATA_TYPE AS type, coalesce(t.TABLE_ROWS, 0) AS est
     FROM information_schema.COLUMNS c JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
     WHERE t.TABLE_TYPE = 'BASE TABLE' AND c.TABLE_SCHEMA IN (?) ORDER BY c.TABLE_SCHEMA, c.TABLE_NAME, c.ORDINAL_POSITION`, [schemas]);
  const grants = new Map();
  try {
    // mysql.columns_priv: information_schema shows a non-administrator only its own grants.
    for (const g of await query("SELECT DISTINCT Db AS s, Table_name AS t, Column_name AS c FROM mysql.columns_priv WHERE Db IN (?)", [schemas])) {
      const k = g.s + "." + g.t;
      grants.set(k, new Set([...(grants.get(k) ?? []), g.c]));
    }
  } catch (e) {
    errors.push(`column grants could not be read (${e.code ?? "error"})`);
  }
  const tables = new Map();
  for (const c of cols) {
    const key = c.s + "." + c.t;
    if (!tables.has(key)) tables.set(key, { schema: c.s, table: c.t, rowsEstimate: Math.max(0, Number(c.est)), columns: [] });
    tables.get(key).columns.push({ name: c.c, type: c.type });
  }
  const entries = [];
  let sampled = 0;
  const truncated = tables.size > maxTables;
  for (const t of [...tables.values()].slice(0, maxTables)) {
    const text = t.columns.filter((c) => textual.test(c.type));
    const from = ident(t.schema) + "." + ident(t.table);
    let rows = null;
    if (sampleRows > 0 && text.length) {
      try {
        // RAND(seed) is reproducible for the same data and seed.
        rows = await query(`SELECT ${text.map((c) => `CAST(${ident(c.name)} AS CHAR) AS ${ident(c.name)}`).join(", ")} FROM ${from} ORDER BY RAND(?) LIMIT ?`, [seed, sampleRows]);
        sampled++;
      } catch (e) {
        errors.push(`${t.schema}.${t.table}: could not sample (${e.code ?? "error"})`);
      }
    }
    let rowCount = t.rowsEstimate, rowCountExact = false;
    if (rows && t.rowsEstimate <= 1_000_000) {
      try {
        rowCount = Number((await query(`SELECT count(*) AS n FROM ${from}`))[0].n);
        rowCountExact = true;
      } catch (e) {
        errors.push(`${t.schema}.${t.table}: could not count rows (${e.code ?? "error"})`);
      }
    }
    const columns = [];
    for (const col of t.columns) {
      const found = nameCategories(col.name).map((category) => ({ category, by: "name" }));
      if (rows && textual.test(col.type)) {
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
    const location = t.schema + "." + t.table;
    const sensitive = columns.map((c) => c.name);
    const restricted = sensitive.filter((c) => grants.get(location)?.has(c));
    const bin = t.columns.filter((c) => binary.test(c.type) && sensitive.includes(c.name)).map((c) => c.name);
    entries.push({
      kind: "table", location, rowsEstimate: t.rowsEstimate, level: levelFor(categories), categories, columns,
      allColumns: t.columns.slice(0, 200).map((c) => ({ name: c.name, type: c.type })),
      protection: { rowSecurity: false, maskedColumns: [], columnGrants: restricted, binaryColumns: bin,
        unprotectedColumns: sensitive.filter((c) => !restricted.includes(c) && !bin.includes(c)) },
      ...(rows ? { sampling: { rows: rows.length, method: "random" }, volume } : {}),
    });
  }
  return {
    format, system: "mysql", source, observedAt: new Date().toISOString(), ruleset: RULESET_VERSION,
    protection: { connection: { tls, serverSsl: secure === null ? null : "require_secure_transport=" + secure } },
    coverage: { complete: !truncated && errors.length === 0, sampled: sampleRows > 0, sampling: sampleRows > 0 ? "random" : "names only", sampleRows, seed, tables: entries.length, tablesSampled: sampled },
    errors: errors.slice(0, 50), entries,
  };
}
