// Shared per-table classification on the relay: column names always, sampled values when given.
// Returns categories per column with tiers and row estimates, and the table's volume estimate.
// Values stay in memory here; nothing returned contains them.
import { contentCategories, contentMap, estimateRows, levelFor, nameCategories } from "./classifier.mjs";
import { detect } from "./agent/privacy-guard.mjs";

// columns: [{name}], text: the sampled columns, rows: sampled rows (objects by column name) or null.
export function classifyTable({ columns: all, text, rows, rowCount }) {
  const sampledNames = new Set(text.map((c) => c.name));
  const columns = [];
  for (const col of all) {
    const found = nameCategories(col.name).map((category) => ({ category, by: "name" }));
    if (rows && sampledNames.has(col.name)) {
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
    volume = { unit: "rows with at least one identifier", rowCount, rowCountExact: false, sampled: rows.length,
      candidates: estimateRows(any, rows.length, rowCount), confirmed: estimateRows(confirmed, rows.length, rowCount) };
  }
  return { columns, categories, level: levelFor(categories), volume };
}
