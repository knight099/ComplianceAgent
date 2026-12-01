// Measures the personal-data detectors on the generated golden corpus (~10,000 records).
//   node scripts/eval-detectors.mjs            JavaScript (relay, database classification)
//   node scripts/eval-detectors.mjs --python   also the laptop scanner (Python)
//   node scripts/eval-detectors.mjs --check    fail if any number drops below the baseline
// Precision/recall "any" counts every tier; "high" counts confirmed matches only, which is what
// headline numbers use. Baseline: tests/fixtures/detector-baseline.json.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { buildCorpus, score } from "../lib/detector-corpus.mjs";
import { detect, RULESET_VERSION } from "../lib/agent/privacy-guard.mjs";

const jsNames = { aadhaar: "aadhaar", pan: "pan", gstin: "gstin", card: "card", email: "email", phone: "phone",
  ifsc: "ifsc", iban: "iban", "date of birth": "date of birth", address: "address" };
const pyNames = { aadhaar: "Aadhaar number", pan: "PAN", gstin: "GSTIN", card: "payment card number", email: "email address", phone: "phone number",
  ifsc: "IFSC code", iban: "IBAN", "date of birth": "date of birth", address: "address" };
const best = (t) => (t.high ? "high" : t.medium ? "medium" : "low");

export function evaluate({ python = false } = {}) {
  const records = buildCorpus();
  const result = { ruleset: RULESET_VERSION, records: records.length, javascript: null, python: null };
  result.javascript = score(records, (text) => {
    const found = detect(text);
    return Object.fromEntries(Object.entries(jsNames).filter(([, n]) => found[n]).map(([k, n]) => [k, best(found[n])]));
  });
  if (python) {
    const py = "import json,sys\nsys.path.insert(0,'collectors')\nimport content_scan\nout=[]\nfor t in json.load(sys.stdin):\n    tiers={}\n    content_scan.detect(t,tiers)\n    out.append(tiers)\nprint(json.dumps(out))";
    const results = JSON.parse(execFileSync("python3", ["-c", py], { input: JSON.stringify(records.map((r) => r.text)), maxBuffer: 64 << 20 }).toString());
    let i = 0;
    result.python = score(records, () => {
      const found = results[i++];
      return Object.fromEntries(Object.entries(pyNames).filter(([, n]) => found[n]).map(([k, n]) => [k, best(found[n])]));
    });
  }
  return result;
}

export function belowBaseline(result, baseline) {
  const problems = [];
  for (const lang of ["javascript", "python"])
    if (result[lang])
      for (const [kind, min] of Object.entries(baseline))
        for (const [metric, floor] of Object.entries(min))
          if (result[lang][kind][metric] + 1e-9 < floor) problems.push(`${lang} ${kind} ${metric} ${result[lang][kind][metric].toFixed(3)} < ${floor}`);
  return problems;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const python = process.argv.includes("--python");
  const result = evaluate({ python });
  const pct = (x) => (x * 100).toFixed(1).padStart(6) + "%";
  console.log(`Detector ruleset ${result.ruleset} · ${result.records} records`);
  for (const lang of ["javascript", "python"]) {
    if (!result[lang]) continue;
    console.log(`\n${lang}\nidentifier   precision   recall   confirmed-precision   confirmed-recall (with context)`);
    for (const [k, m] of Object.entries(result[lang]))
      console.log(`${k.padEnd(14)} ${pct(m.precision)}   ${pct(m.recall)}   ${pct(m.highPrecision)}              ${pct(m.highRecall)}`);
  }
  if (process.argv.includes("--check")) {
    const problems = belowBaseline(result, JSON.parse(readFileSync("tests/fixtures/detector-baseline.json", "utf8")));
    if (problems.length) {
      console.error("\nBelow baseline:\n  " + problems.join("\n  "));
      process.exit(1);
    }
    console.log("\nAll identifiers at or above the baseline.");
  }
}
