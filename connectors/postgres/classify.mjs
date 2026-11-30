// Read-only classification of PostgreSQL tables. Column names are checked always; with sampling
// on, up to N values per text-like column are read inside a read-only transaction and checked
// locally. Only categories and match ratios are reported, never values.
import { contentCategories, format, levelFor, nameCategories } from "../../lib/classifier.mjs";

const ident = (s) => '"' + String(s).replace(/"/g, '""') + '"';
const textual = /^(text|character varying|character|json|jsonb|uuid|citext|bigint|integer|numeric)$/;

export async function classifyPostgres(query, { source, schemas = ["public"], sampleRows = 100, maxTables = 500 }) {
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
    const columns = [];
    for (const col of t.columns) {
      const found = nameCategories(col.name).map((category) => ({ category, by: "name" }));
      if (sampleRows > 0 && textual.test(col.type)) {
        try {
          const { rows } = await query(
            `SELECT ${ident(col.name)}::text AS v FROM ${ident(t.schema)}.${ident(t.table)} WHERE ${ident(col.name)} IS NOT NULL LIMIT $1`, [sampleRows]);
          sampled++;
          for (const m of contentCategories(rows.map((r) => r.v)))
            if (!found.some((f) => f.category === m.category)) found.push({ category: m.category, by: "content", ratio: m.ratio });
            else Object.assign(found.find((f) => f.category === m.category), { by: "name and content", ratio: m.ratio });
        } catch (e) {
          errors.push(`${t.schema}.${t.table}.${col.name}: could not sample (${e.code ?? "error"})`);
        }
      }
      if (found.length) columns.push({ name: col.name, categories: found });
    }
    const categories = [...new Set(columns.flatMap((c) => c.categories.map((x) => x.category)))];
    entries.push({ kind: "table", location: t.schema + "." + t.table, rowsEstimate: t.rowsEstimate, level: levelFor(categories), categories, columns });
  }
  return {
    format, system: "postgres", source, observedAt: new Date().toISOString(),
    coverage: { complete: !truncated && errors.length === 0, sampled: sampleRows > 0, tables: entries.length },
    errors: errors.slice(0, 50), entries,
  };
}
