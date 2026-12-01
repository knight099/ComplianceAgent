import test from "node:test";
import assert from "node:assert/strict";
import { estimateRows } from "../lib/classifier.mjs";
import { formatRows } from "../lib/format-rows.mjs";

test("row estimates carry a 95% interval and are exact when the whole table was read", () => {
  assert.deepEqual(estimateRows(1, 400, 400), { estimate: 1, low: 1, high: 1, exact: true });
  const v = estimateRows(100, 1000, 50000);
  assert.equal(v.estimate, 5000);
  assert.ok(v.low < 5000 && v.high > 5000 && v.high - v.low < 2500);
  const none = estimateRows(0, 1000, 50000);
  assert.equal(none.low, 0);
  assert.ok(none.high > 0, "finding nothing in a sample does not prove zero");
  assert.ok(estimateRows(5, 1000, 2_000_000).low >= 5, "never below what was actually seen");
  // Coverage of the interval over many simulated samples (~95%).
  let hits = 0, seed = 7;
  const rand = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  for (let i = 0; i < 400; i++) {
    let k = 0;
    for (let j = 0; j < 500; j++) if (rand() < 0.08) k++;
    const e = estimateRows(k, 500, 100000);
    if (e.low <= 8000 && 8000 <= e.high) hits++;
  }
  assert.ok(hits / 400 > 0.9, `interval coverage ${hits / 400}`);
  assert.equal(formatRows({ estimate: 1, low: 1, high: 1, exact: true }), "1 row (exact)");
  assert.equal(formatRows(v), `≈ 5,000 rows (${v.low.toLocaleString("en-US")}–${v.high.toLocaleString("en-US")})`);
});
