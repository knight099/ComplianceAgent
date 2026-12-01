import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { renderAuditPdf } from "../lib/audit-report.mjs";
import { resetSigningKey, signReport, signingKey, verifyReport } from "../lib/report-signing.mjs";

const data = {
  people: [{ employeeId: "EMP104", open: 1, status: "access open", systems: [
    { system: "aws", source: "aws:123456789012", account: "iam/jordan.lee", decision: "ACCESS_RETAINED", paths: ["Active access key …1234"], observedAt: "2026-11-30T10:00:00Z", removal: { state: "proposed" } },
    { system: "entra", source: "entra:contoso", account: null, decision: "UNKNOWN", reason: "No Entra account carries this employee ID", observedAt: "2026-11-30T10:00:00Z" },
  ] }],
  removals: [{ employee: "EMP104", system: "github", account: "jordan-lee", action: "github.remove_member", state: "verified", proposer: "alice", approver: "bob",
    created_at: "2026-11-30T09:00:00Z", decided_at: "2026-11-30T09:05:00Z", executed_at: "2026-11-30T09:06:00Z", verified_at: "2026-11-30T09:10:00Z",
    verification_report: "a".repeat(64), receipt: { detail: "removed organization membership" } }],
  sharing: [{ id: "b".repeat(64), source: "m365:contoso", observedAt: "2026-11-30T08:00:00Z", coverage: { complete: true }, summary: { withPersonalData: 1 },
    findings: [{ name: "Benefits (copy).docx", site: "HR", library: "Documents", categories: { email: 2 }, links: [{ type: "edit", expires: null }], fix: null }] }],
  laptops: [{ device: "LT-104", owner: "EMP104", receipt: "c".repeat(64), observed: "2026-11-30T07:00:00Z", partial: true, stats: { inspected: 120, with_findings: 3 }, totals: { "AWS access key": 1 } }],
  ai: [{ operation: "investigate", mode: "model", masked: 4 }, { operation: "plan", mode: "rules", masked: 0 }],
  reviews: [{ id: "d".repeat(64), source: "payroll", observed_at: "2026-11-30T06:00:00Z" }],
  leaverReports: [{ id: "e".repeat(64), system: "aws", source: "aws:123456789012", observed_at: "2026-11-30T10:00:00Z", coverage: { iamUsers: true, identityCenter: false } }],
};

test("renders a valid multi-section PDF with the evidence index", () => {
  const { pdf, summary } = renderAuditPdf(data, { organization: "northstar", generatedBy: "alice", reportId: "r-1", keyId: "k1", now: new Date("2026-11-30T12:00:00Z") });
  const text = pdf.toString("latin1");
  assert.ok(text.startsWith("%PDF-1.4") && text.trimEnd().endsWith("%%EOF"));
  for (const s of ["Open access by person", "Removal log", "Microsoft 365 files shared with anyone", "Laptop data scans", "Coverage gaps", "AI use", "Evidence index", "How to verify",
    "EMP104", "Benefits \\(copy\\).docx", "identityCenter not fully read", "e".repeat(64)])
    assert.ok(text.includes(s), s);
  assert.equal(summary.removalsVerified, 1);
  assert.equal(summary.publicFilesWithPersonalData, 1);
  // xref offsets point at real objects
  const xref = Number(text.match(/startxref\n(\d+)/)[1]);
  assert.ok(text.slice(xref).startsWith("xref"));
  const offsets = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n/gm)].map((m) => Number(m[1]));
  offsets.forEach((o, i) => assert.ok(text.slice(o).startsWith(i + 1 + " 0 obj"), "object " + (i + 1)));
  if (process.env.CI_PDFTOTEXT !== "0") {
    try {
      const dir = mkdtempSync(join(tmpdir(), "pdf-"));
      writeFileSync(join(dir, "r.pdf"), pdf);
      const extracted = execFileSync("pdftotext", [join(dir, "r.pdf"), "-"], { encoding: "utf8" });
      assert.match(extracted, /Removal log/);
    } catch (e) {
      if (e.code !== "ENOENT") throw e; // pdftotext not installed: structural checks above still apply
    }
  }
});

test("signing detects any change and the offline verifier agrees", () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-"));
  resetSigningKey();
  const env = { DATA_DIR: dir };
  const { pdf } = renderAuditPdf(data, { organization: "o", generatedBy: "a", reportId: "r-2", keyId: signingKey(env).keyId });
  const sig = signReport(pdf, env);
  const { publicPem } = signingKey(env);
  assert.ok(verifyReport(pdf, sig.signature, publicPem));
  const tampered = Buffer.from(pdf);
  tampered[tampered.length - 20] ^= 1;
  assert.equal(verifyReport(tampered, sig.signature, publicPem), false);
  writeFileSync(join(dir, "r.pdf"), pdf);
  writeFileSync(join(dir, "sig.json"), JSON.stringify({ id: "r-2", ...sig }));
  writeFileSync(join(dir, "key.pem"), publicPem);
  assert.match(execFileSync("node", ["scripts/verify-report.mjs", join(dir, "r.pdf"), join(dir, "sig.json"), join(dir, "key.pem")], { encoding: "utf8" }), /matches, signature valid/);
  writeFileSync(join(dir, "r.pdf"), tampered);
  assert.throws(() => execFileSync("node", ["scripts/verify-report.mjs", join(dir, "r.pdf"), join(dir, "sig.json"), join(dir, "key.pem")], { stdio: "pipe" }));
  resetSigningKey();
});

test("coverage comes first, with the denominator and canary results", () => {
  const coverage = { headline: "Scanned 3 of an estimated 5 systems", estimated: 5, covered: 3, windows: { laptopPostureDays: 7, laptopScanDays: 30, systemDays: 7 },
    laptops: { estimated: 3, posture: 2, scanned: 1, notCovered: ["LT-9"] }, systems: { estimated: 2, covered: 1, notCovered: ["github:acme"] } };
  const canaries = [{ source: "payroll", location: "public.customers", category: "aadhaar", planted_at: "2026-11-29T00:00:00Z", scannedAt: "2026-11-30T00:00:00Z", result: "missed" }];
  const { pdf, summary } = renderAuditPdf(data, { organization: "o", generatedBy: "a", reportId: "r-3", keyId: "k1", coverage, canaries });
  const text = pdf.toString("latin1");
  const at = (s) => text.indexOf(s);
  assert.ok(at("Scanned 3 of an estimated 5 systems") > 0);
  assert.ok(at("Scanned 3 of an estimated 5 systems") < at("Summary"), "coverage before the summary");
  for (const s of ["LT-9", "github:acme", "MISSED", "public.customers"]) assert.ok(text.includes(s), s);
  assert.deepEqual(summary.coverage, { estimated: 5, covered: 3 });
});

test("protection is shown beside each sensitive location", () => {
  const d = { ...data, leaverReports: [{ ...data.leaverReports[0], storage: [{ bucket: "hr-exports", encryption: "none", kms: false, publicAccessBlocked: false }] }] };
  const classifications = [{ source: "payroll", confirmed: 1, needsReview: 0, protection: { connection: { tls: false, serverSsl: "off" } },
    entries: [{ location: "public.salaries", level: "financial", categories: ["salary"], confidence: "confirmed", reviewed: true,
      protection: { rowSecurity: false, maskedColumns: [], columnGrants: [], binaryColumns: [], unprotectedColumns: ["salary"] } }] }];
  const text = renderAuditPdf(d, { organization: "o", generatedBy: "a", reportId: "r-4", keyId: "k1", classifications }).pdf.toString("latin1");
  for (const s of ["S3 bucket protection", "hr-exports", "NOT fully blocked", "in clear:", "NOT encrypted", "Password-"]) assert.ok(text.includes(s), s);
});

test("breach register and impact estimate in the report", () => {
  const impact = { systems: [{ system: "payroll-db", kind: "database", observedAt: "2026-11-30T00:00:00Z", rows: { estimate: 10000, low: 10000, high: 10000, exact: true }, otherCopies: [{}] }], notCollected: [] };
  const breaches = [{ title: "Payroll export emailed", discovered_at: "2026-11-27T00:00:00Z", deadline: "2026-11-30T00:00:00Z", board: "overdue", systems: ["payroll-db"] }];
  const text = renderAuditPdf(data, { organization: "o", generatedBy: "a", reportId: "r-5", keyId: "k1", impact, breaches }).pdf.toString("latin1");
  for (const s of ["Breach impact estimate", "Personal data breaches", "overdue", "Payroll export emailed"]) assert.ok(text.includes(s), s);
});
