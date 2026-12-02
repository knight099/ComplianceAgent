import test from "node:test";
import assert from "node:assert/strict";
import { mediumHits, suggestCategories, triageHits, unnamedColumns } from "../lib/agent/metadata-classifier.mjs";
import { environmentOf } from "../lib/environment.mjs";
import { resetCircuits } from "../lib/agent/model-client.mjs";

const report = {
  source: "payroll-db",
  entries: [
    { kind: "table", location: "public.customers", columns: [
        { name: "pan_no", categories: [{ category: "pan", by: "name and content", tier: "high", ratio: 1 }] },
        { name: "contact", categories: [{ category: "email", by: "content", tier: "medium", ratio: 0.9, matches: 45, sampled: 50 }] },
      ],
      allColumns: [{ name: "id", type: "integer" }, { name: "pan_no", type: "text" }, { name: "contact", type: "text" }, { name: "cust_uid_no", type: "text" }, { name: "mob_1", type: "text" }, { name: "created_at", type: "timestamp" }] },
    { kind: "table", location: "public.email_templates", columns: [{ name: "body", categories: [{ category: "email", by: "content", tier: "medium", ratio: 0.2 }] }],
      allColumns: [{ name: "body", type: "text" }] },
    { kind: "table", location: "qa_seed.users", columns: [{ name: "note", categories: [{ category: "phone", by: "content", tier: "medium", ratio: 0.3 }] }], allColumns: [{ name: "note", type: "text" }] },
  ],
};

test("metadata inputs carry names and context only", () => {
  const cols = unnamedColumns(report);
  assert.deepEqual(cols.map((c) => c.column), ["id", "cust_uid_no", "mob_1", "created_at"], "classified columns are left out");
  const hits = mediumHits(report, environmentOf);
  assert.deepEqual(hits.map((h) => [h.table, h.column, h.environment]), [["public.customers", "contact", "production"], ["public.email_templates", "body", "production"], ["qa_seed.users", "note", "test"]]);
  assert.deepEqual(hits[0].neighbours, ["pan"]);
});

test("rules: suggestions from names, triage from context", async () => {
  const s = await suggestCategories(unnamedColumns(report), null);
  assert.deepEqual(s.suggestions.map((x) => [x.column, x.category]), [["cust_uid_no", "aadhaar"], ["mob_1", "phone"]]);
  const t = await triageHits(mediumHits(report, environmentOf), null);
  assert.deepEqual(t.decisions.map((d) => d.kind), ["real record", "template", "test data"]);
});

test("model: only metadata is sent, invented IDs are dropped, skipped hits fall back to rules", async () => {
  resetCircuits();
  const bodies = [];
  const answers = [
    { suggestions: [{ id: "C2", category: "aadhaar", reason: "uid suggests Aadhaar" }, { id: "C99", category: "pan", reason: "invented" }] },
    { decisions: [{ id: "H2", kind: "template", reason: "email templates table" }] },
  ];
  const send = async (url, init) => {
    bodies.push(init.body);
    const isTriage = init.body.includes("H1");
    return Response.json({ choices: [{ message: { content: JSON.stringify(isTriage ? answers[1] : answers[0]) } }] });
  };
  const conn = { endpoint: "https://llm.test/v1/chat/completions", model: "m" };
  const opts = { sleep: async () => {}, env: {}, send };
  const s = await suggestCategories(unnamedColumns(report), conn, opts);
  assert.equal(s.mode, "model");
  assert.deepEqual(s.suggestions.map((x) => [x.column, x.category]), [["cust_uid_no", "aadhaar"]]);
  assert.equal(s.dropped, 1);
  const t = await triageHits(mediumHits(report, environmentOf), conn, opts);
  assert.deepEqual(t.decisions.map((d) => [d.id, d.kind]), [["H1", "real record"], ["H2", "template"], ["H3", "test data"]]);
  const sent = bodies.join("\n");
  for (const k of ["values", "samples"]) assert.ok(!sent.includes('"' + k + '"'), "no values are sent");
  const bad = await suggestCategories(unnamedColumns(report), conn, { ...opts, send: async () => Response.json({ choices: [{ message: { content: "not json" } }] }) });
  assert.equal(bad.mode, "rules");
  assert.ok(bad.fallback);
});
