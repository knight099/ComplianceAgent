import test from "node:test";
import assert from "node:assert/strict";
import { findingsOf, planChecks, reportOf, stepOf } from "../lib/demo-live-audit.mjs";
import { parsePolicy } from "../lib/demo-laptop-policy.mjs";

const policy = parsePolicy("policy.md", [
  "Aadhaar and PAN numbers may only be stored on laptops of HR and Payroll staff.",
  "Payment card numbers must never be stored on laptops.",
  "Employees may only keep files from systems they have been granted access to.",
].join("\n"));
const events = [
  { type: "file", file: "folder-1/HR/Payroll/payroll.csv", status: "findings", categories: { "Aadhaar number": 3 } },
  { type: "file", file: "folder-1/Sales/cards.json", status: "findings", categories: { "payment card number": 2 } },
  { type: "file", file: "folder-1/Sales/leads.tsv", status: "findings", categories: { "email address": 4 } },
  { type: "file", file: "folder-1/Notes/x.md", status: "clean", categories: {} },
  { type: "file", file: "folder-1/Misc/photo.jpg", status: "not inspected", reason: "OCR not enabled", categories: {} },
];

test("each policy rule becomes a check with the evidence it needs", () => {
  const checks = planChecks(policy);
  assert.equal(checks.length, 3);
  assert.deepEqual(checks[0].evidence, ["Laptop agent: kinds of data in each file", "Identity directory: the user's role"]);
  assert.match(checks[2].evidence.join(), /which systems the user can open/);
  assert.equal(checks[1].quote, "Payment card numbers must never be stored on laptops.");
});

test("findings, steps and the report follow the live audit", () => {
  const f = findingsOf(events, "sam", policy);
  assert.deepEqual(f.map((x) => [x.name, x.severity, x.verdict]), [["HR/Payroll/payroll.csv", "critical", "no-access"], ["Sales/cards.json", "critical", "violation"]]);
  assert.deepEqual(findingsOf(events, "priya", policy).map((x) => [x.name, x.verdict]), [["Sales/cards.json", "no-access"], ["Sales/leads.tsv", "no-access"]],
    "HR may hold the payroll file, but Priya cannot open the CRM the sales files came from");

  const s = { policy, planApproved: { by: "Alex Kapoor", at: "2026-12-02T10:00:00Z" }, baseline: null, fixes: {}, history: [] };
  assert.equal(stepOf({ ...s, policy: null }), "policies");
  assert.equal(stepOf({ ...s, planApproved: null }), "plan");
  assert.equal(stepOf(s), "audit");
  s.baseline = { at: "2026-12-02T10:05:00Z", run: 3, device: "LT-1", folder: "demo_folder", person: "sam", policy, events, stats: { files_seen: 5, inspected: 4 } };
  assert.equal(stepOf(s), "findings");
  s.fixes["folder-1/HR/Payroll/payroll.csv"] = { action: "quarantine", status: "executed" };
  assert.equal(stepOf(s), "fix");
  s.fixes["folder-1/HR/Payroll/payroll.csv"].status = "verified";
  s.fixes["folder-1/Sales/cards.json"] = { action: "exception", status: "accepted", reason: "Refund queue, until Friday" };
  assert.equal(stepOf(s), "report");

  const r = reportOf(s);
  assert.deepEqual(r.findings.map((x) => x.status), ["fixed", "exception"]);
  assert.deepEqual(r.checks.map((c) => [c.failing, c.open]), [[1, 0], [1, 0], [1, 0]]);
  assert.deepEqual(r.notInspected, [{ name: "Misc/photo.jpg", reason: "OCR not enabled" }]);
  assert.equal(r.laptop.user.name, "Sam Mehta");
});
