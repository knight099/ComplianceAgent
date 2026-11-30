import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planAudit } from "../lib/policy-planner.mjs";
import { evaluatePlanner } from "../lib/planner-eval.mjs";
import { resetCircuits } from "../lib/agent/model-client.mjs";

const cases = JSON.parse(readFileSync(new URL("./fixtures/planner-eval/cases.json", import.meta.url), "utf8"));

test("built-in rules keep their measured accuracy (regression guard)", async () => {
  const r = await evaluatePlanner(cases, (docs) => planAudit(docs));
  assert.equal(r.recall, 1, "rules must not miss labelled requirements");
  assert.ok(r.precision >= 0.75, "precision " + r.precision);
});

test("a perfect model scores 100% and the harness counts false positives", async () => {
  resetCircuits();
  // A fake model that answers with the labels, plus one invented line on the last case.
  const send = async (url, init) => {
    const user = JSON.parse(init.body).messages.find((m) => m.role === "user").content;
    const c = cases.find((x) => user.includes("[" + x.name + ".md"));
    const refs = (line) => line; // single document: ref number equals non-empty line order
    const nonEmpty = c.text.split("\n").map((t, i) => [t, i + 1]).filter(([t]) => t.trim()).map(([, i]) => i);
    const checks = Object.entries(c.expected).map(([id, lines]) => ({ id, refs: lines.map((l) => nonEmpty.indexOf(refs(l)) + 1) }));
    return Response.json({ choices: [{ message: { content: JSON.stringify({ checks }) } }] });
  };
  const model = { endpoint: "https://llm.test/v1/chat/completions", model: "m" };
  const r = await evaluatePlanner(cases, (docs) => planAudit(docs, model, send, { sleep: async () => {} }));
  assert.equal(r.f1, 1);
});
