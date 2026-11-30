import test from "node:test";
import assert from "node:assert/strict";
import { modelRequest, parseModelPlan, planAudit, rulePlan, screen } from "../lib/policy-planner.mjs";
import { documents } from "../lib/demo-enterprise.mjs";

const docs = [
  { name: "Exit.md", text: "# Exit procedure\n§2 Remove payroll database access on the last day.\n§3 Disable Entra ID and GitHub accounts within 24 hours." },
  { name: "Privacy.md", text: "§5 Never share personal files through a public link. Contact dpo@example.com or +91 98765 43210.\n§6 Laptops need BitLocker.\n§7 Annual training." },
];

test("rules plan cites the matching lines", () => {
  const plan = Object.fromEntries(rulePlan(docs).map((p) => [p.id, p.citations.map((c) => c.file + ":" + c.line)]));
  assert.deepEqual(plan, {
    database: ["Exit.md:2"],
    identity: ["Exit.md:3"],
    sharing: ["Privacy.md:1"],
    laptops: ["Privacy.md:2"],
  });
});

test("personal identifiers are masked before text goes to a model", () => {
  const { messages, masked } = modelRequest(docs);
  const body = JSON.stringify(messages);
  assert.equal(masked, 2);
  assert.ok(!body.includes("dpo@example.com"));
  assert.ok(!body.includes("98765"));
  assert.equal(screen("Effective 2026-07-01 under §5.1").masked, 0, "dates are kept");
  assert.equal(screen("PAN ABCDE1234F, Aadhaar 1234 5678 9012").masked, 2);
});

test("model plan keeps only catalog checks and real lines, with quotes from the document", () => {
  const reply = '```json\n{"checks":[{"id":"database","refs":[2,99]},{"id":"delete-everything","refs":[1]},{"id":"laptops","refs":[5]}]}\n```';
  const { plan, rejected } = parseModelPlan(reply, docs);
  assert.equal(rejected, 2);
  assert.deepEqual(plan.map((p) => p.id), ["database", "laptops"]);
  assert.equal(plan[0].citations[0].quote, "§2 Remove payroll database access on the last day.");
});

test("planAudit uses the model and falls back to rules on failure", async () => {
  let sent;
  const ok = async (url, request) => {
    sent = JSON.parse(request.body);
    return Response.json({ choices: [{ message: { content: '{"checks":[{"id":"sharing","refs":[4]}]}' } }] });
  };
  const modelPlan = await planAudit(docs, { endpoint: "https://model.test", model: "m", key: "k" }, ok);
  assert.equal(modelPlan.mode, "model");
  assert.deepEqual(modelPlan.checks.map((c) => c.id), ["sharing"]);
  assert.equal(sent.model, "m");
  assert.ok(modelPlan.unmatched.length > 0);

  const broken = async () => Response.json({ choices: [{ message: { content: "not json" } }] });
  const fallback = await planAudit(docs, { endpoint: "https://model.test", model: "m" }, broken);
  assert.equal(fallback.mode, "rules");
  assert.equal(fallback.checks.length, 4);
  assert.ok(fallback.fallback);
});

test("demo documents produce all four checks", () => {
  assert.equal(rulePlan(documents).length, 4);
});
