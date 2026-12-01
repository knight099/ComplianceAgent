import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { maskPersonalData, detect } from "../lib/agent/privacy-guard.mjs";

// The laptop scanner (Python) and the relay/AI guard (JavaScript) implement the same detectors.
// Shared cases keep them in agreement.
const { cases, pythonNames } = JSON.parse(readFileSync("tests/fixtures/detector-vectors.json", "utf8"));

test("the JavaScript detectors match the shared cases", () => {
  for (const c of cases) {
    const found = Object.keys(maskPersonalData(c.text, { env: {} }).categories);
    // The AI privacy guard masks every address, anchored or not (it errs towards hiding);
    // discovery counts an address only next to a strong identifier.
    if (c.expect || c.category !== "address") assert.equal(found.includes(c.category), c.expect, `${c.category}: ${c.text}`);
    const tiers = detect(c.text)[c.category];
    assert.equal(!!tiers, c.expect, `detect ${c.category}: ${c.text}`);
    if (c.tier) assert.equal(tiers[c.tier], 1, `${c.text} should be ${c.tier}: ${JSON.stringify(tiers)}`);
  }
});

test("context from a column name raises the tier", () => {
  assert.equal(detect("2341 2341 2346").aadhaar.medium, 1);
  assert.equal(detect("2341 2341 2346", { context: "customer_aadhaar_no" }).aadhaar.high, 1);
  assert.equal(detect("9876543210", { context: "mobile" }).phone.medium, 1, "a phone number never reaches high");
});

test("the Python laptop scanner matches the same cases", () => {
  const py = `import json,sys\nsys.path.insert(0,'collectors')\nimport content_scan\nout=[]\nfor t in json.loads(sys.argv[1]):\n    tiers={}\n    content_scan.detect(t,tiers)\n    out.append(tiers)\nprint(json.dumps(out))`;
  const results = JSON.parse(execFileSync("python3", ["-c", py, JSON.stringify(cases.map((c) => c.text))]).toString());
  cases.forEach((c, i) => {
    const t = results[i][pythonNames[c.category]];
    assert.equal(!!t, c.expect, `${c.category}: ${c.text}`);
    if (c.tier) assert.equal(t[c.tier], 1, `${c.text} should be ${c.tier} in Python: ${JSON.stringify(t)}`);
  });
});
