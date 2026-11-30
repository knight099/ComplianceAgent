import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maskPersonalData, guardMessages } from "../lib/agent/privacy-guard.mjs";
import { callModel, resetCircuits } from "../lib/agent/model-client.mjs";
import { investigate } from "../lib/agent/investigator.mjs";
import { planAudit } from "../lib/policy-planner.mjs";
import { complete } from "../lib/ai.mjs";

// Values that must never reach a model, from every kind of source.
const canaries = {
  email: "jordan.lee@northstar.example",
  phone: "+91 98765 43210",
  aadhaar: "2345 6789 0124",
  pan: "ABCPE1234F",
  card: "4111 1111 1111 1111",
  ssn: "123-45-6789",
  iban: "GB82 WEST 1234 5698 7654 32",
  awsAccount: "123456789012",
  awsKey: "AKIAABCDEFGHIJKLMNOP",
  githubToken: "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
  jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
  dbPassword: "postgres://payroll_admin:Sup3rS3cret@db.internal/payroll",
  ip: "10.24.8.17",
  employeeId: "EMP104",
  dbRole: "jlee_reader",
  githubLogin: "jordan-lee-gh",
  iamUser: "jordan.lee",
  operator: "alex.morgan",
  name: "Jordan Lee",
};
const leaked = (bodies) =>
  Object.entries(canaries).filter(([, v]) => bodies.some((b) => b.includes(v) || b.includes(v.replace(/ /g, ""))));

function recorder(reply) {
  const bodies = [];
  const send = async (url, init) => {
    bodies.push(init.body);
    return Response.json({ choices: [{ message: typeof reply === "function" ? reply(bodies.length) : reply }] });
  };
  return { send, bodies };
}
const fast = { sleep: async () => {} };

test("guard masks each category and leaves safe text alone", () => {
  const { text, categories } = maskPersonalData(Object.values(canaries).slice(0, 13).join(" | "));
  for (const v of Object.values(canaries).slice(0, 13)) assert.ok(!text.includes(v), v);
  assert.ok(Object.keys(categories).length >= 12);
  const safe = "Person-1 via Account-2 on public.salaries, policy v3, observed 2026-11-30T00:00:00Z, sha 9f86d081884c7d65, 1,000 records";
  assert.equal(maskPersonalData(safe).text, safe);
  assert.equal(maskPersonalData("password=hunter2hunter2").text, "password=[secret]");
  const names = join(mkdtempSync(join(tmpdir(), "terms-")), "names.txt");
  writeFileSync(names, "Jordan Lee\nPriya Shah\n");
  assert.equal(maskPersonalData("Ask Priya Shah about Jordan Lee", { env: { AI_REDACT_TERMS_FILE: names } }).text,
    "Ask [identifier] about [identifier]");
});

test("every model call is guarded, even if a caller forgets", async () => {
  resetCircuits();
  const { send, bodies } = recorder({ content: "ok" });
  await callModel({ endpoint: "https://llm.test/v1/chat/completions", model: "m" },
    { messages: [{ role: "user", content: JSON.stringify(canaries) }], identifiers: [canaries.employeeId, canaries.dbRole, canaries.githubLogin, canaries.iamUser, canaries.operator] },
    { ...fast, send, env: {} });
  assert.deepEqual(leaked(bodies).map(([k]) => k), ["name"], "only a free-text name without a redaction list can pass");
  const guarded = guardMessages([{ role: "assistant", content: null, toolCalls: [{ id: "1", name: "x", arguments: { q: canaries.email } }] }]);
  assert.equal(guarded.messages[0].toolCalls[0].arguments.q, "[email]");
});

test("investigator: planted SQL, AWS and GitHub data never reaches the model", async () => {
  resetCircuits();
  const c = canaries;
  const caseData = {
    incident: { source: "payroll", policy_id: "kyc", employee: c.employeeId, account: c.dbRole, resource: ["public", "salaries"],
      opened_at: "2026-11-20T00:00:00Z", last_excess_at: "2026-11-29T00:00:00Z", findings: 1, verified_at: null, owner: c.operator,
      activity: [{ type: "investigation", actor: c.operator, recorded_at: "2026-11-29T00:00:00Z", note: c.phone }] },
    review: { observedAt: "2026-11-29T00:00:00Z", hrObserved: "2026-11-29T00:00:00Z", policy: { id: "kyc", version: 1, reference: "Ask " + c.email },
      row: { employeeId: c.employeeId, databaseRole: c.dbRole, businessRole: "Analyst " + c.pan, resource: ["public", "salaries"],
        classification: "personal " + c.aadhaar, observed: "read", expected: "none", outcome: "EXCESS_ACCESS",
        evidence: { employment: "terminated", directTableSelect: true, readableAs: [c.dbRole], tableGrantPaths: [[c.dbRole, "finance_" + c.iamUser]],
          reason: "role owned by " + c.email + " from " + c.ip, observations: [] } } },
    otherSystems: [
      { system: "github", decision: "ACCESS_RETAINED", account: c.githubLogin, paths: ["Team " + c.name, "token " + c.githubToken], observedAt: "2026-11-30T00:00:00Z", reason: null },
      { system: "aws", decision: "ACCESS_RETAINED", account: c.iamUser, paths: ["Account " + c.awsAccount, "Key " + c.awsKey, "Policy " + c.dbPassword, "SSO access to account " + c.awsAccount + " as " + c.name, "Can assume role " + c.name, "Named in S3 bucket policy " + c.iamUser], observedAt: "2026-11-30T00:00:00Z", reason: c.jwt },
    ],
  };
  const tools = ["get_incident", "get_access_evidence", "get_identity_evidence", "get_policy", "get_other_system_access", "list_actions"];
  const { send, bodies } = recorder((n) => n === 1
    ? { content: null, tool_calls: tools.map((t, i) => ({ id: "c" + i, type: "function", function: { name: t, arguments: "{}" } })) }
    : { content: '{"summary":"done","risk":"high","findings":[],"recommendations":[]}' });
  const r = await investigate(caseData, { endpoint: "https://llm.test/v1/chat/completions", model: "m" }, { ...fast, send, env: {} });
  assert.equal(r.mode, "model");
  assert.ok(r.masked > 0);
  assert.deepEqual(leaked(bodies), [], "no planted value, including the free-text name, reaches the model");
  assert.ok(bodies[1].includes("team membership"), "the kind of access is still visible to the agent");
});

test("investigator with a redaction list hides free-text names too", async () => {
  resetCircuits();
  const names = join(mkdtempSync(join(tmpdir(), "terms-")), "names.txt");
  writeFileSync(names, canaries.name + "\n");
  const { send, bodies } = recorder({ content: '{"summary":"x","risk":"low","findings":[],"recommendations":[]}' });
  await callModel({ endpoint: "https://llm.test/v1/chat/completions", model: "m" },
    { messages: [{ role: "user", content: "Team " + canaries.name }] }, { ...fast, send, env: { AI_REDACT_TERMS_FILE: names } });
  assert.deepEqual(leaked(bodies), []);
});

test("planner and summary: documents and laptop scan text are masked", async () => {
  resetCircuits();
  const { send, bodies } = recorder({ content: '{"checks":[]}' });
  const laptopFinding = "folder-1/HR/" + canaries.name + " salary " + canaries.aadhaar + ".xlsx email " + canaries.email;
  await planAudit([{ name: "sop.md", text: Object.values(canaries).join("\n") + "\nRemove payroll database access.\n" + laptopFinding }],
    { endpoint: "https://llm.test/v1/chat/completions", model: "m" }, send, { ...fast, env: {} });
  assert.deepEqual(leaked(bodies).map(([k]) => k).filter((k) => !["employeeId", "dbRole", "githubLogin", "iamUser", "operator", "name"].includes(k)), [],
    "pattern-detectable personal data is always masked in documents");

  const summary = recorder({ content: "fine" });
  await complete({ OpenAI: { endpoint: "https://llm.test/v1/chat/completions", models: ["m"] } },
    { op: "explain", provider: "OpenAI", model: "m", key: "k" },
    { retained: 3, unknown: 0, no_scoped_grant: 12, stale: false }, summary.send);
  assert.deepEqual(leaked(summary.bodies), []);
});
