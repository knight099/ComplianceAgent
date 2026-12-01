import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { evaluate, belowBaseline } from "../scripts/eval-detectors.mjs";

// The golden corpus (about 10,000 synthetic records with adversarial look-alikes) must keep every
// identifier at or above its baseline, in both the relay (JavaScript) and laptop (Python) detectors.
test("detectors stay at or above their precision and recall baseline", () => {
  const result = evaluate({ python: true });
  assert.ok(result.records >= 10000);
  const baseline = JSON.parse(readFileSync("tests/fixtures/detector-baseline.json", "utf8"));
  assert.deepEqual(belowBaseline(result, baseline), []);
  for (const lang of ["javascript", "python"])
    for (const [kind, m] of Object.entries(result[lang]))
      assert.ok(m.highPrecision >= 0.95, `${lang} ${kind}: confirmed matches must be at least 95% precise (headline numbers)`);
});
