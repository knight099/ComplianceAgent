import test from "node:test";
import assert from "node:assert/strict";
import { investigatePerson, personRules } from "../lib/agent/person-investigator.mjs";
import { resetCircuits } from "../lib/agent/model-client.mjs";

const caseData = {
  employee: "EMP104",
  person: {
    employeeId: "EMP104", laptops: [{ device: "LT-104", withFindings: 2 }],
    systems: [
      { system: "github", source: "github:acme", account: "jordan-lee", decision: "ACCESS_RETAINED", paths: ["Organization member", "Team Payroll Ops (Jordan's team)"], observedAt: new Date().toISOString(), removal: null },
      { system: "mysql", source: "mysql:payroll", account: "jlee@%", decision: "ACCESS_RETAINED", paths: ["Account can sign in", "SELECT on schema payroll"], observedAt: new Date().toISOString() },
      { system: "okta", source: "okta:acme.okta.com", account: "jordan.lee@acme.com", decision: "UNKNOWN", reason: "No Okta user carries this employee ID in profile.employeeNumber", observedAt: new Date().toISOString() },
      { system: "aws", source: "aws:123456789012", account: "iam/jlee", decision: "NO_ACCESS", paths: [], observedAt: new Date().toISOString(), removal: { state: "verified" } },
    ],
  },
  history: {
    intervals: [
      { system: "mysql", source: "mysql:payroll", account: "jlee@%", target: "payroll.salaries", state: "access", from: "2026-10-01T00:00:00Z", until: null, lastSeen: "2026-11-30T00:00:00Z" },
      { system: "github", source: "github:acme", account: "jordan-lee", target: "Team Payroll Ops (Jordan's team)", state: "access", from: "2026-11-01T00:00:00Z", until: null, lastSeen: "2026-11-30T00:00:00Z" },
    ],
    events: [
      { at: "2026-11-20T00:00:00Z", kind: "removal requested", system: "aws", source: "aws:123456789012", by: "priya.sharma" },
      { at: "2026-11-21T00:00:00Z", kind: "removal verified", system: "aws", source: "aws:123456789012" },
    ],
  },
  exposure: [{ source: "mysql:payroll", tables: [{ location: "payroll.salaries", level: "financial", categories: ["salary", "pan"] }] }],
};
const conn = { endpoint: "https://llm.test/v1/chat/completions", model: "m" };
const fast = { sleep: async () => {}, env: {} };
const call = (id, name) => ({ id, type: "function", function: { name, arguments: "{}" } });

test("rule investigation across systems without a model", () => {
  const r = personRules(caseData);
  assert.equal(r.mode, "rules");
  assert.equal(r.risk, "high", "open access to a database with sensitive tables");
  assert.ok(r.findings.some((f) => /github, mysql/.test(f.statement)));
  assert.ok(r.findings.some((f) => /independent re-check/.test(f.statement)));
  assert.deepEqual(r.recommendations.map((x) => x.action), ["propose_removals", "fix_identity_mapping", "request_fresh_collection", "review_data_exposure"]);
});

test("the agent sees aliases and categories only; answers are restored and citations enforced", async () => {
  resetCircuits();
  const bodies = [];
  const replies = [
    { content: null, tool_calls: [call("a", "get_person"), call("b", "get_current_access"), call("c", "get_access_history")] },
    { content: null, tool_calls: [call("d", "get_data_exposure"), call("e", "get_removals")] },
    { content: JSON.stringify({
      summary: "Person-1 can still read payroll on System-2 through Account-2.", risk: "high",
      findings: [{ statement: "Person-1 still reads payroll.salaries.", evidence: ["T4"] }, { statement: "Invented.", evidence: ["T42"] }],
      recommendations: [{ action: "propose_removals", reason: "Remove Account-1 and Account-2." }],
    }) },
  ];
  const send = async (url, init) => {
    bodies.push(init.body);
    return Response.json({ choices: [{ message: replies.shift() }] });
  };
  const r = await investigatePerson(caseData, conn, { ...fast, send });
  assert.equal(r.mode, "model");
  const sent = bodies.join("\n");
  for (const secret of ["EMP104", "jordan-lee", "jlee@%", "jordan.lee@acme.com", "github:acme", "mysql:payroll", "priya.sharma", "Jordan", "Payroll Ops", "LT-104"])
    assert.ok(!sent.includes(secret), secret + " must not reach the model");
  assert.ok(sent.includes("payroll.salaries") && sent.includes("salary"), "table names and categories are shared");
  assert.equal(r.summary, "EMP104 can still read payroll on mysql:payroll through jlee@%.");
  assert.deepEqual(r.findings, [{ statement: "EMP104 still reads payroll.salaries.", evidence: ["T4"] }]);
  assert.equal(r.droppedFindings, 1);
  assert.equal(r.recommendations[0].reason, "Remove jordan-lee and jlee@%.");
});

test("a failing model falls back to the rules", async () => {
  resetCircuits();
  const r = await investigatePerson(caseData, conn, { ...fast, send: async () => new Response("no", { status: 500 }) });
  assert.equal(r.mode, "rules");
  assert.ok(r.fallback);
});
