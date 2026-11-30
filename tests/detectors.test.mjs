import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { maskPersonalData } from "../lib/agent/privacy-guard.mjs";

// The laptop scanner (Python) and the relay/AI guard (JavaScript) implement the same detectors.
// Shared cases keep them in agreement.
const { cases, pythonNames } = JSON.parse(readFileSync("tests/fixtures/detector-vectors.json", "utf8"));

test("the JavaScript detectors match the shared cases", () => {
  for (const c of cases) {
    const found = Object.keys(maskPersonalData(c.text, { env: {} }).categories);
    assert.equal(found.includes(c.category), c.expect, `${c.category}: ${c.text}`);
  }
});

test("the Python laptop scanner matches the same cases", () => {
  const py = `import json,sys\nsys.path.insert(0,'collectors')\nimport content_scan\nprint(json.dumps([content_scan.detect(t) for t in json.loads(sys.argv[1])]))`;
  const results = JSON.parse(execFileSync("python3", ["-c", py, JSON.stringify(cases.map((c) => c.text))]).toString());
  cases.forEach((c, i) => assert.equal(pythonNames[c.category] in results[i], c.expect, `${c.category}: ${c.text}`));
});
