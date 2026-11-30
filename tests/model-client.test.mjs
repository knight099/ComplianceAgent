import test from "node:test";
import assert from "node:assert/strict";
import { callModel, resetCircuits, toWire, fromWire } from "../lib/agent/model-client.mjs";
import { callForJson, extractJson, validate } from "../lib/agent/structured.mjs";

const conn = { endpoint: "https://llm.test/v1/chat/completions", model: "m", key: "k" };
const ok = (text) => Response.json({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 3, completion_tokens: 2 } });
const fast = { sleep: async () => {}, env: {} };

test("retries 429 and 5xx, then succeeds", async () => {
  resetCircuits();
  const statuses = [429, 503];
  let calls = 0;
  const send = async () => (calls++, statuses.length ? new Response("", { status: statuses.shift(), headers: { "retry-after": "1" } }) : ok("hi"));
  const r = await callModel(conn, { messages: [{ role: "user", content: "x" }] }, { ...fast, send });
  assert.equal(r.text, "hi");
  assert.equal(r.attempts, 3);
  assert.equal(calls, 3);
});

test("does not retry client errors", async () => {
  resetCircuits();
  let calls = 0;
  const send = async () => (calls++, new Response("", { status: 401 }));
  await assert.rejects(callModel(conn, { messages: [] }, { ...fast, send }), (e) => e.code === "http" && e.status === 401);
  assert.equal(calls, 1);
});

test("opens the circuit after repeated failures and AI_DISABLED stops calls", async () => {
  resetCircuits();
  let calls = 0;
  const send = async () => (calls++, new Response("", { status: 500 }));
  for (let i = 0; i < 5; i++) await assert.rejects(callModel(conn, { messages: [] }, { ...fast, send, retries: 0 }));
  await assert.rejects(callModel(conn, { messages: [] }, { ...fast, send }), (e) => e.code === "circuit_open");
  assert.equal(calls, 5);
  resetCircuits();
  await assert.rejects(callModel(conn, { messages: [] }, { ...fast, send, env: { AI_DISABLED: "1" } }), (e) => e.code === "disabled");
  assert.equal(calls, 5);
});

test("speaks the Anthropic Messages API", async () => {
  resetCircuits();
  let seen;
  const send = async (url, init) => {
    seen = { url, headers: init.headers, body: JSON.parse(init.body) };
    return Response.json({ content: [{ type: "tool_use", id: "tu1", name: "get_incident", input: {} }], usage: { input_tokens: 5, output_tokens: 1 } });
  };
  const r = await callModel(
    { endpoint: "https://api.anthropic.com/v1/messages", model: "claude", key: "secret" },
    { messages: [{ role: "system", content: "S" }, { role: "user", content: "U" }], tools: [{ name: "get_incident", description: "d", parameters: { type: "object" } }] },
    { ...fast, send },
  );
  assert.equal(seen.headers["x-api-key"], "secret");
  assert.equal(seen.body.system, "S");
  assert.equal(seen.body.tools[0].input_schema.type, "object");
  assert.deepEqual(r.toolCalls, [{ id: "tu1", name: "get_incident", arguments: {} }]);
  const wire = toWire("anthropic", { model: "c", maxTokens: 10, messages: [{ role: "tool", toolCallId: "tu1", content: "{}" }] });
  assert.equal(wire.messages[0].content[0].type, "tool_result");
  assert.deepEqual(fromWire("openai", { choices: [{ message: { content: null, tool_calls: [{ id: "1", function: { name: "x", arguments: "{bad" } }] } }] }).toolCalls[0].arguments, { __invalid: true });
});

test("structured output: extraction, validation and one repair", async () => {
  assert.deepEqual(extractJson('Sure!\n```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('Here: {"a":2} done'), { a: 2 });
  const schema = { type: "object", required: ["n"], additionalProperties: false, properties: { n: { type: "integer" } } };
  assert.deepEqual(validate(schema, { n: 1 }), []);
  assert.equal(validate(schema, { n: "1", x: 1 }).length, 2);
  assert.deepEqual(validate(schema, []), ["$ must be object"]);
  resetCircuits();
  const replies = ['{"n":"one"}', '{"n":1}'];
  let prompts;
  const send = async (url, init) => ((prompts = JSON.parse(init.body).messages), ok(replies.shift()));
  const r = await callForJson(conn, [{ role: "user", content: "give n" }], schema, { ...fast, send });
  assert.deepEqual(r.value, { n: 1 });
  assert.equal(r.repaired, true);
  assert.match(prompts.at(-1).content, /invalid/);
});
