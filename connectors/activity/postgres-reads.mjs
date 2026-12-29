// PostgreSQL: which database roles (other than ComplyOS's own login) read how many rows from tables, from the
// pg_stat_statements extension (needs pg_read_all_stats). The statistics only grow, so each run
// keeps the totals and reports what changed since the previous run (the relay keeps the previous
// totals in a local file). Query texts are reduced to the tables they touch; no values are read.
// Every table read in bulk is reported; ComplyOS matches the tables to its data map to decide which
// reads matter, so the relay does not need to know which tables are sensitive.
import { LIMITS, format } from "./common.mjs";

const tableRefs = (query) => [...new Set([...String(query).matchAll(/\b(?:from|join)\s+((?:"?[\w$]+"?\.)?"?[\w$]+"?)/gi)].map((m) => m[1].replace(/"/g, "").toLowerCase()))];

export async function collectPostgresReads(query, { source, sensitive = null, previous = {}, schemas = ["public"], minRows = 1000 }, now = Date.now()) {
  const errors = [];
  // Totals are kept as a list (a database cannot store the NUL separator used in the lookup keys).
  const totals = [];
  const before = new Map((Array.isArray(previous.list) ? previous.list : []).map((x) => [x.role + "\u0000" + x.table, x]));
  const reads = [];
  let complete = false;
  try {
    const { rows } = await query(`SELECT r.rolname AS role, s.query, s.calls::bigint AS calls, s.rows::bigint AS rows
      FROM pg_stat_statements s JOIN pg_roles r ON r.oid = s.userid
      WHERE s.dbid = (SELECT oid FROM pg_database WHERE datname = current_database()) AND r.rolname <> current_user
        AND s.query ~* '^\\s*(select|with|copy)'`, []);
    const wanted = sensitive ? new Set(sensitive.map((t) => t.toLowerCase())) : null;
    const qualify = (t) => (t.includes(".") ? t : schemas[0] + "." + t);
    const sums = new Map();
    for (const r of rows) {
      for (const t of tableRefs(r.query).map(qualify)) {
        if (wanted && !wanted.has(t)) continue;
        const k = r.role + "\u0000" + t;
        const s = sums.get(k) ?? { role: r.role, table: t, rows: 0, calls: 0 };
        s.rows += Number(r.rows);
        s.calls += Number(r.calls);
        sums.set(k, s);
      }
    }
    for (const [k, s] of sums) {
      if (totals.length < 20000) totals.push({ role: s.role, table: s.table, rows: s.rows, calls: s.calls });
      const was = before.get(k) ?? { rows: 0, calls: 0 };
      // A reset of the statistics makes the totals smaller: count from zero again.
      const rowsRead = s.rows >= was.rows ? s.rows - was.rows : s.rows;
      const calls = s.calls >= was.calls ? s.calls - was.calls : s.calls;
      if (rowsRead >= minRows && reads.length < LIMITS.reads) reads.push({ role: s.role, table: s.table, rows: rowsRead, calls });
    }
    complete = true;
  } catch (e) {
    errors.push(/pg_stat_statements/.test(e.message) ? "pg_stat_statements is not installed or not readable (grant pg_read_all_stats)" : "reads: " + (e.code ?? e.message));
  }
  return {
    report: { format, system: "postgres", kind: "reads", source, observedAt: new Date(now).toISOString(), window: { from: previous.__at ?? null, to: new Date(now).toISOString() },
      coverage: { reads: complete, complete }, errors, summary: { roles: new Set(reads.map((r) => r.role)).size, rowsRead: reads.reduce((n, r) => n + r.rows, 0) },
      reads: reads.sort((a, b) => b.rows - a.rows) },
    totals: { list: totals, __at: new Date(now).toISOString() },
  };
}
