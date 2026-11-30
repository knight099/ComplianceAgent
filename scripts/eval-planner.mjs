// Measures the audit planner on labelled policies.
//   node scripts/eval-planner.mjs                 # built-in rules
//   EVAL_ENDPOINT=https://api.openai.com/v1/chat/completions EVAL_MODEL=gpt-4o-mini EVAL_KEY=... node scripts/eval-planner.mjs
//   EVAL_CASES=/secure/my-labelled-sops.json ...  # your own labelled documents
import { readFileSync } from "node:fs";
import { planAudit } from "../lib/policy-planner.mjs";
import { evaluatePlanner } from "../lib/planner-eval.mjs";

const cases = JSON.parse(readFileSync(process.env.EVAL_CASES || new URL("../tests/fixtures/planner-eval/cases.json", import.meta.url), "utf8"));
const model = process.env.EVAL_ENDPOINT
  ? { endpoint: process.env.EVAL_ENDPOINT, model: process.env.EVAL_MODEL, key: process.env.EVAL_KEY }
  : undefined;
const result = await evaluatePlanner(cases, (docs) => planAudit(docs, model));
const pct = (n) => (n * 100).toFixed(0) + "%";
console.log(`${model ? "Model " + model.model : "Built-in rules"} · precision ${pct(result.precision)} · recall ${pct(result.recall)} · F1 ${pct(result.f1)}`);
for (const d of result.details)
  if (d.extra.length || d.missed.length || d.mode !== (model ? "model" : "rules"))
    console.log(`  ${d.case} [${d.mode}] extra: ${d.extra.join(", ") || "-"} · missed: ${d.missed.join(", ") || "-"}`);
const target = Number(process.env.EVAL_MIN_F1 ?? 0);
if (result.f1 < target) process.exitCode = 1;
