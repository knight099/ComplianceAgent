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
