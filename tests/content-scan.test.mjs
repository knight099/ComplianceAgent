import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHmac } from "node:crypto";
import { verifyDeviceUpload } from "../lib/evidence.mjs";

// Builds a minimal .docx (a zip with word/document.xml) without extra dependencies.
function docx(text) {
  const py = `import zipfile,sys\nz=zipfile.ZipFile(sys.argv[1],'w')\nz.writestr('word/document.xml','<w:document><w:t>'+sys.argv[2]+'</w:t></w:document>')\nz.close()`;
  return (path) => execFileSync("python3", ["-c", py, path, text]);
}

test("endpoint scan reports categories and counts, never the values", () => {
  const dir = mkdtempSync(join(tmpdir(), "complyos-scan-"));
  const work = join(dir, "Work");
  mkdirSync(join(work, "src"), { recursive: true });
  mkdirSync(join(work, "node_modules", "pkg"), { recursive: true });
  writeFileSync(join(work, "customers.csv"), "name,email,phone,aadhaar\nA,a.person@example.com,+91 98765 43210,2345 6789 0124\n");
  writeFileSync(join(work, "src", "config.py"), 'AWS_KEY = "AKIAABCDEFGHIJKLMNOP"\npassword = "S3cretPassw0rd!"\n');
  writeFileSync(join(work, "node_modules", "pkg", "leak.js"), 'const k = "AKIAZZZZZZZZZZZZZZZZ";');
  writeFileSync(join(work, "photo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(work, "notes.txt"), "Nothing sensitive here. Meeting on 2026-11-30.");
  docx("PAN ABCPE1234F card 4111 1111 1111 1111")(join(work, "payroll.docx"));
  symlinkSync("/etc/passwd", join(work, "link.txt"));
  const key = "ab".repeat(32);
  const config = join(dir, "device.json");
  writeFileSync(config, JSON.stringify({ device: "LT-104", key, content_scan: { roots: [work], ocr: false } }));
  const out = join(dir, "bundle.json");
  execFileSync("python3", ["collectors/content_scan.py", config, out]);

  const bundle = JSON.parse(readFileSync(out, "utf8"));
  const { observation } = verifyDeviceUpload(bundle, { "LT-104": { key, organization: "acme" } });
  const scan = observation.facts[0];
  assert.equal(observation.collector, "content-scan/1");
  const byFile = Object.fromEntries(scan.findings.map((f) => [f.file, f]));
  assert.deepEqual(Object.keys(byFile).sort(), ["folder-1/customers.csv", "folder-1/payroll.docx", "folder-1/src/config.py"]);
  assert.deepEqual(byFile["folder-1/customers.csv"].categories, { "Aadhaar number": 1, "email address": 1, "phone number": 1 });
  assert.deepEqual(byFile["folder-1/payroll.docx"].categories, { PAN: 1, "payment card number": 1 });
  assert.deepEqual(byFile["folder-1/src/config.py"].categories, { "AWS access key": 1, "API key or password in code": 1 });
  // Confidence tiers: the CSV header names the Aadhaar column (confirmed); the Word file says "PAN" and "card".
  assert.deepEqual(byFile["folder-1/customers.csv"].confidence["Aadhaar number"], { high: 1, medium: 0, low: 0 });
  assert.deepEqual(byFile["folder-1/payroll.docx"].confidence.PAN, { high: 1, medium: 0, low: 0 });
  assert.equal(scan.confidence["payment card number"].high, 1);
  assert.equal(scan.ruleset, "2026.12.3", "every scan names the detection rules it used");
  assert.equal(scan.stats.not_inspected["OCR not enabled"], 1, "images are counted as not inspected");
  assert.equal(scan.partial, false);
  const raw = Buffer.from(bundle.payload, "base64").toString();
  for (const secret of ["a.person@example.com", "98765", "2345 6789 0124", "AKIAABCDEFGHIJKLMNOP", "S3cretPassw0rd", "ABCPE1234F", "4111", "AKIAZZZZ", "root:"])
    assert.ok(!raw.includes(secret), secret + " must not leave the laptop");
  assert.equal(bundle.mac, createHmac("sha256", Buffer.from(key, "hex")).update(Buffer.from(bundle.payload, "base64")).digest("hex"));
});

test("hashed path mode hides file names and missing roots are refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "complyos-scan-"));
  writeFileSync(join(dir, "secret-plans.txt"), "contact me at x.y@example.org");
  const config = join(dir, "device.json");
  writeFileSync(config, JSON.stringify({ device: "LT-1", key: "cd".repeat(32), content_scan: { roots: [dir], paths: "hashed", exclude: ["*device.json", "*bundle*"] } }));
  execFileSync("python3", ["collectors/content_scan.py", config, join(dir, "bundle.out")]);
  const payload = Buffer.from(JSON.parse(readFileSync(join(dir, "bundle.out"), "utf8")).payload, "base64").toString();
  assert.ok(!payload.includes("secret-plans"));
  assert.match(JSON.parse(payload).facts[0].findings[0].file, /^[0-9a-f]{24}$/);
  writeFileSync(config, JSON.stringify({ device: "LT-1", key: "cd".repeat(32), content_scan: {} }));
  assert.throws(() => execFileSync("python3", ["collectors/content_scan.py", config, join(dir, "b2")], { stdio: "pipe" }));
});

test("password-protected Office and PDF files are counted, and marked on findings", () => {
  const dir = mkdtempSync(join(tmpdir(), "complyos-scan-"));
  // Encrypted OOXML: an OLE compound file with an EncryptionInfo stream name (UTF-16).
  const cfb = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(504), Buffer.from("EncryptionInfo", "utf16le"), Buffer.alloc(64)]);
  writeFileSync(join(dir, "salaries.xlsx"), cfb);
  // Owner-password PDF: readable text, /Encrypt in the trailer.
  writeFileSync(join(dir, "kyc.pdf"), "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<</Encrypt 5 0 R>>\n%%EOF\n");
  docx("Aadhaar 2345 6789 0124")(join(dir, "open.docx"));
  const config = join(dir, "device.json");
  writeFileSync(config, JSON.stringify({ device: "LT-5", key: "ef".repeat(32), content_scan: { roots: [dir], exclude: ["*device.json", "*bundle*"] } }));
  execFileSync("python3", ["collectors/content_scan.py", config, join(dir, "bundle.out")]);
  const { observation } = verifyDeviceUpload(JSON.parse(readFileSync(join(dir, "bundle.out"), "utf8")), { "LT-5": { key: "ef".repeat(32), organization: "o" } });
  const scan = observation.facts[0];
  assert.equal(scan.stats.password_protected, 2);
  assert.equal(scan.stats.not_inspected["password-protected"], 1, "encrypted Office content cannot be read and is not guessed");
  assert.equal(scan.findings.find((f) => f.file === "folder-1/open.docx").protection, "none");
});
