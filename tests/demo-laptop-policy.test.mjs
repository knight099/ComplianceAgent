import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { auditFile, parsePolicy, personById } from "../lib/demo-laptop-policy.mjs";

const policyFiles = ["docx", "pdf", "md"].map((ext) => "demo_policy/Northstar Data Handling Policy." + ext);

test("the sample policy gives the same ten quoted rules from Word, PDF and Markdown", () => {
  const parsed = policyFiles.map((file) => parsePolicy(file, execFileSync("python3", ["collectors/extract_text.py", file]).toString()));
  for (const p of parsed) {
    assert.equal(p.rules.length, 10, p.name);
    assert.deepEqual(p.rules.map((r) => r.kind), ["category", "category", "category", "category", "category", "category", "category", "backup", "access", "duplicate"]);
    assert.deepEqual(p.rules[0].roles, ["HR", "Payroll"]);
    assert.deepEqual(p.rules[0].categories, ["Aadhaar number", "PAN"]);
    assert.match(p.rules[3].quote, /^Customer contact details .* Sales, Support and HR staff\.$/, "a sentence wrapped over two lines is quoted whole");
    assert.deepEqual(p.notCovered, ["US SSN"]);
  }
});

test("a file is audited against the policy and against the laptop user's access", () => {
  const policy = parsePolicy("policy.md", [
    "Aadhaar and PAN numbers may only be stored on laptops of HR and Payroll staff.",
    "Payment card numbers must never be stored on laptops.",
    "Employees may only keep files from systems they have been granted access to.",
    "Backups of personal data must not be kept on laptops.",
  ].join("\n"));
  const payroll = { file: "folder-1/HR/Payroll/payroll.csv", status: "findings", categories: { "Aadhaar number": 3, PAN: 3 }, environment: "production" };
  const sam = auditFile(payroll, personById("sam"), policy);
  assert.equal(sam.verdict, "no-access");
  assert.equal(sam.source, "Payroll system");
  assert.deepEqual(sam.reasons.map((r) => r.kind), ["no-access", "policy"]);
  assert.equal(sam.reasons[1].rule.line, 1);
  assert.equal(auditFile(payroll, personById("priya"), policy).verdict, "allowed", "HR and Payroll staff may hold it");
  const cards = { file: "folder-1/Sales/cards.json", status: "findings", categories: { "payment card number": 2 } };
  assert.equal(auditFile(cards, personById("sam"), policy).verdict, "violation", "never allowed, even with access");
  const backup = { file: "folder-1/Backups/employee_master_2025.csv.gz", status: "findings", categories: { PAN: 1 }, environment: "backup" };
  assert.ok(auditFile(backup, personById("priya"), policy).reasons.some((r) => r.text === "Backup copy of personal data"));
  assert.equal(auditFile({ file: "folder-1/Notes/x.md", status: "clean", categories: {} }, personById("sam"), policy).verdict, "clean");
  assert.equal(auditFile(payroll, personById("sam"), null).verdict, "allowed", "without a policy nothing is judged");
});
