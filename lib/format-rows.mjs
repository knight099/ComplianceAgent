// "≈ 5,000 rows (4,200–5,900)" or "1 row (exact)".
export function formatRows(v) {
  if (!v) return "-";
  const n = (x) => Number(x).toLocaleString("en-US");
  const unit = v.estimate === 1 ? " row" : " rows";
  return v.exact ? n(v.estimate) + unit + " (exact)" : "≈ " + n(v.estimate) + unit + " (" + n(v.low) + "–" + n(v.high) + ")";
}

