// Scores an audit planner against labelled policy documents.
// A true positive is a proposed (check, line) pair that the label also contains.
export async function evaluatePlanner(cases, plan) {
  let tp = 0, fp = 0, fn = 0;
  const details = [];
  for (const c of cases) {
    const docs = [{ name: c.name + ".md", text: c.text }];
    const result = await plan(docs);
    const got = new Set(result.checks.flatMap((k) => k.citations.map((x) => k.id + ":" + x.line)));
    const want = new Set(Object.entries(c.expected).flatMap(([id, lines]) => lines.map((l) => id + ":" + l)));
    const hit = [...got].filter((x) => want.has(x)).length;
    tp += hit;
    fp += got.size - hit;
    fn += want.size - hit;
    details.push({ case: c.name, mode: result.mode, extra: [...got].filter((x) => !want.has(x)), missed: [...want].filter((x) => !got.has(x)) });
  }
  const precision = tp + fp ? tp / (tp + fp) : 1;
  const recall = tp + fn ? tp / (tp + fn) : 1;
  return { precision, recall, f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0, tp, fp, fn, details };
}
