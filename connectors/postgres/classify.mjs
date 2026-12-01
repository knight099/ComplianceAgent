// Read-only classification of PostgreSQL tables. Column names are checked always; with sampling
// on, a random sample of up to N rows per table is read inside a read-only transaction and its
// values are checked locally. Only categories, match counts and sample sizes are reported, never
// values. A column is classified when matches are common (prevalence); a single checksum- or
// format-validated sensitive value is also reported (presence), because rare data is still data.
import { contentCategories, contentMap, estimateRows, format, levelFor, nameCategories, RULESET_VERSION } from "../../lib/classifier.mjs";
import { detect } from "../../lib/agent/privacy-guard.mjs";

const ident = (s) => '"' + String(s).replace(/"/g, '""') + '"';
const textual = /^(text|character varying|character|json|jsonb|uuid|citext|bigint|integer|numeric)$/;

// One random sample per table covering all text-like columns. Small tables are shuffled whole;
// larger ones use Bernoulli row sampling, and very large ones block sampling (cheap, page-level),
// each topped up by a shuffled read if the sample comes back short.
// The sample is reproducible: the same seed on the same data selects the same rows, so an
// auditor can re-run a classification and get the same numbers. The seed is recorded.
export async function sampleTable(query, t, columns, n, seed = 0) {
  const list = columns.map((c) => `${ident(c.name)}::text AS ${ident(c.name)}`).join(", ");
  const from = `${ident(t.schema)}.${ident(t.table)}`;
  const est = t.rowsEstimate;
  const pct = (factor) => Math.min(100, Math.max(0.0001, (n * factor * 100) / est)).toFixed(4);
  const s = Math.trunc(seed) % 2147483647;
  let method = "random", rows;
  if (est > 5_000_000) {
    method = "block sample";
    ({ rows } = await query(`SELECT ${list} FROM ${from} TABLESAMPLE SYSTEM (${pct(10)}) REPEATABLE (${s}) LIMIT $1`, [n]));
  } else if (est > 20_000) {
    method = "row sample";
    ({ rows } = await query(`SELECT ${list} FROM ${from} TABLESAMPLE BERNOULLI (${pct(3)}) REPEATABLE (${s}) LIMIT $1`, [n]));
  }
  if (!rows || rows.length < Math.min(n, est) / 2) {
    method = "random";
    ({ rows } = await query(`SELECT ${list} FROM ${from} ORDER BY md5(ctid::text || $2::text) LIMIT $1`, [n, String(s)]));
  }
  return { rows, method };
}

export async function classifyPostgres(query, { source, schemas = ["public"], sampleRows = 100, maxTables = 500, seed = Math.floor(Math.random() * 2147483646) + 1 }) {
  if (!Array.isArray(schemas) || !schemas.length) throw Error("List the schemas to classify");
  const errors = [];
  const { rows: cols } = await query(
    `SELECT c.table_schema, c.table_name, c.column_name, c.data_type, coalesce(s.reltuples, 0)::bigint AS estimate
     FROM information_schema.columns c
     JOIN information_schema.tables t ON t.table_schema=c.table_schema AND t.table_name=c.table_name AND t.table_type='BASE TABLE'
     LEFT JOIN pg_class s ON s.relname=c.table_name AND s.relnamespace=(SELECT oid FROM pg_namespace WHERE nspname=c.table_schema)
     WHERE c.table_schema = ANY($1) ORDER BY c.table_schema, c.table_name, c.ordinal_position`, [schemas]);
  const tables = new Map();
  for (const c of cols) {
    const key = c.table_schema + "." + c.table_name;
    if (!tables.has(key)) tables.set(key, { schema: c.table_schema, table: c.table_name, rowsEstimate: Math.max(0, Number(c.estimate)), columns: [] });
    tables.get(key).columns.push({ name: c.column_name, type: c.data_type });
  }
  const entries = [];
  let sampled = 0, truncated = tables.size > maxTables;
  for (const t of [...tables.values()].slice(0, maxTables)) {
    const text = t.columns.filter((c) => textual.test(c.type));
    let sample = null;
    if (sampleRows > 0 && text.length) {
      try {
        sample = await sampleTable(query, t, text, sampleRows, seed);
        sampled++;
      } catch (e) {
        errors.push(`${t.schema}.${t.table}: could not sample (${e.code ?? "error"})`);
      }
    }
    // Row count for volume estimates: exact where counting is cheap, otherwise the planner's estimate.
    let rowCount = t.rowsEstimate, rowCountExact = false;
    if (sample && t.rowsEstimate <= 1_000_000) {
      try {
        rowCount = Number((await query(`SELECT count(*)::bigint AS n FROM ${ident(t.schema)}.${ident(t.table)}`, [])).rows[0].n);
        rowCountExact = true;
      } catch (e) {
        errors.push(`${t.schema}.${t.table}: could not count rows (${e.code ?? "error"})`);
      }
    }
    const columns = [];
    for (const col of t.columns) {
      const found = nameCategories(col.name).map((category) => ({ category, by: "name" }));
      if (sample && textual.test(col.type)) {
        for (const m of contentCategories(sample.rows.map((r) => r[col.name]), { context: col.name })) {
          const how = m.prevalent ? "content" : "rare content";
          const detail = { ratio: m.ratio, matches: m.matches, sampled: m.sampled, confidence: m.confidence, tier: m.tier,
            rows: estimateRows(m.matches, sample.rows.length, rowCount) };
          const existing = found.find((f) => f.category === m.category);
          if (existing) Object.assign(existing, { by: "name and " + how }, detail);
          else found.push({ category: m.category, by: how, ...detail });
        }
      }
      if (found.length) columns.push({ name: col.name, categories: found });
    }
    const categories = [...new Set(columns.flatMap((c) => c.categories.map((x) => x.category)))];
    // Rows holding at least one identifier (any column): validated or named (medium or high), and
    // the confirmed subset (high). The unit is rows, not distinct people.
    let volume;
    if (sample) {
      let any = 0, confirmed = 0;
      for (const row of sample.rows) {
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
      volume = {
        unit: "rows with at least one identifier",
        rowCount, rowCountExact, sampled: sample.rows.length,
        candidates: estimateRows(any, sample.rows.length, rowCount),
        confirmed: estimateRows(confirmed, sample.rows.length, rowCount),
      };
    }
    entries.push({ kind: "table", location: t.schema + "." + t.table, rowsEstimate: t.rowsEstimate, level: levelFor(categories), categories, columns,
      ...(sample ? { sampling: { rows: sample.rows.length, method: sample.method }, volume } : {}) });
  }
  return {
    format, system: "postgres", source, observedAt: new Date().toISOString(), ruleset: RULESET_VERSION,
    coverage: { complete: !truncated && errors.length === 0, sampled: sampleRows > 0, sampling: sampleRows > 0 ? "random" : "names only",
      sampleRows, seed, tables: entries.length, tablesSampled: sampled },
    errors: errors.slice(0, 50), entries,
  };
}
