import test from "node:test";
import assert from "node:assert/strict";
import { investigate, ruleInvestigation } from "../lib/agent/investigator.mjs";
import { resetCircuits } from "../lib/agent/model-client.mjs";

const caseData = {
  incident: {
    source: "payroll", policy_id: "kyc", employee: "EMP104", account: "jlee_reader",
    resource: ["public", "salaries"], opened_at: "2026-11-20T00:00:00Z", last_excess_at: "2026-11-29T00:00:00Z",
    findings: 3, verified_at: null, owner: "alex.morgan",
    activity: [{ type: "investigation", recorded_at: "2026-11-29T01:00:00Z", note: "Called Jordan on 555-0100" }],
  },
  review: {
    observedAt: "2026-11-29T00:00:00Z", hrObserved: "2026-11-28T23:00:00Z",
    policy: { id: "kyc", version: 3, reference: "SOP §2" },
    row: {
      employeeId: "EMP104", databaseRole: "jlee_reader", businessRole: "Marketing", resource: ["public", "salaries"],
      classification: "restricted-personal", observed: "read", expected: "none", exception: null, outcome: "EXCESS_ACCESS",
      evidence: {
        employment: "terminated", directTableSelect: true, readableAs: ["jlee_reader"],
        tableGrantPaths: [["jlee_reader", "finance_readers"]],
        observations: [
          { kind: "hr.employment", coverage: "observed", value: "terminated", observedAt: "2026-11-28T23:00:00Z" },
          { kind: "postgres.catalog-select", coverage: "observed", observedAt: "2026-11-29T00:00:00Z" },
        ],
        // A hostile value an attacker could place in a role name.
        reason: null,
      },
    },
  },
};
const conn = { endpoint: "https://llm.test/v1/chat/completions", model: "m" };
const fast = { sleep: async () => {}, env: {} };

function scripted(replies) {
  const bodies = [];
  const send = async (url, init) => {
    bodies.push(init.body);
    const next = replies.shift();
    return Response.json({ choices: [{ message: next }] });
  };
  return { send, bodies };
}
const call = (id, name) => ({ id, type: "function", function: { name, arguments: "{}" } });

test("runs a tool loop, keeps real identifiers away from the model and restores them in the answer", async () => {
  resetCircuits();
  const { send, bodies } = scripted([
    { content: null, tool_calls: [call("a", "get_incident"), call("b", "get_access_evidence")] },
    { content: null, tool_calls: [call("c", "get_identity_evidence")] },
    {
      content: JSON.stringify({
        summary: "Person-1 still reads payroll through Account-1.",
        risk: "high",
        findings: [
          { statement: "Person-1 is terminated.", evidence: ["T3"] },
          { statement: "Made-up claim.", evidence: ["T99"] },
        ],
        recommendations: [{ action: "propose_select_removal", reason: "Direct grant on Account-1." }],
      }),
    },
  ]);
  const r = await investigate(caseData, conn, { ...fast, send });
  assert.equal(r.mode, "model");
  assert.equal(r.summary, "EMP104 still reads payroll through jlee_reader.");
  assert.equal(r.findings.length, 1, "uncited findings are dropped");
  assert.equal(r.droppedFindings, 1);
  assert.equal(r.recommendations[0].reason, "Direct grant on jlee_reader.");
  assert.deepEqual(r.steps.map((s) => s.tool), ["get_incident", "get_access_evidence", "get_identity_evidence"]);
  const sent = bodies.join("");
  for (const secret of ["EMP104", "jlee_reader", "alex.morgan", "555-0100", "Jordan"])
    assert.ok(!sent.includes(secret), secret + " must not reach the model");
});

test("unknown actions, unknown tools and endless loops fall back to rules", async () => {
  resetCircuits();
  const bad = scripted([
    { content: '{"summary":"x","risk":"high","findings":[],"recommendations":[{"action":"drop_database","reason":"y"}]}' },
    { content: '{"summary":"x","risk":"high","findings":[],"recommendations":[{"action":"drop_database","reason":"y"}]}' },
  ]);
  const r1 = await investigate(caseData, conn, { ...fast, send: bad.send });
  assert.equal(r1.mode, "rules");
  assert.match(r1.fallback, /format/);

  resetCircuits();
  const loop = scripted(Array.from({ length: 10 }, (_, i) => ({ content: null, tool_calls: [call("x" + i, "run_sql")] })));
  const r2 = await investigate(caseData, conn, { ...fast, send: loop.send });
  assert.equal(r2.mode, "rules");
  assert.ok(r2.steps.every((s) => !s.ok));
});

test("model outage and kill switch use the rule investigation", async () => {
  resetCircuits();
  const r = await investigate(caseData, conn, { ...fast, send: async () => new Response("", { status: 500 }) });
  assert.equal(r.mode, "rules");
  assert.match(r.fallback, /HTTP 500/);
  const off = await investigate(caseData, conn, { ...fast, env: { AI_DISABLED: "1" } });
  assert.equal(off.fallback, "AI is turned off");
});

test("rule investigation recommends removal for a direct grant", () => {
  const r = ruleInvestigation(caseData);
  assert.equal(r.risk, "high");
  assert.ok(r.recommendations.some((x) => x.action === "propose_select_removal"));
  assert.ok(r.findings.some((f) => /terminated/.test(f.statement)));
});

test("other-system access reaches the agent pseudonymized and drives a recommendation", async () => {
  const withOthers = { ...caseData, otherSystems: [
    { system: "github", decision: "ACCESS_RETAINED", account: "jordan-lee", paths: ["Organization member"], observedAt: "2026-11-30T00:00:00Z", reason: null },
  ] };
  const rules = ruleInvestigation(withOthers);
  assert.ok(rules.recommendations.some((r) => r.action === "revoke_other_system_access"));
  resetCircuits();
  const bodies = [];
  let alias;
  const send = async (url, init) => {
    bodies.push(init.body);
    if (bodies.length === 1)
      return Response.json({ choices: [{ message: { content: null, tool_calls: [call("a", "get_other_system_access")] } }] });
    const tool = JSON.parse(init.body).messages.find((m) => m.role === "tool");
    alias = JSON.parse(tool.content).data[0].account;
    return Response.json({ choices: [{ message: { content: JSON.stringify({ summary: alias + " is still in GitHub.", risk: "high",
      findings: [{ statement: "GitHub access remains for " + alias + ".", evidence: ["T1"] }],
      recommendations: [{ action: "revoke_other_system_access", reason: "Remove " + alias + " from the org." }] }) } }] });
  };
  const r = await investigate(withOthers, conn, { ...fast, send });
  assert.match(alias, /^Account-\d+$/);
  assert.equal(r.mode, "model");
  assert.equal(r.findings[0].statement, "GitHub access remains for jordan-lee.");
  assert.ok(!bodies.join("").includes("jordan-lee"));
});
