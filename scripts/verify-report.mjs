// Offline verification of a ComplyOS audit report.
// Usage: node scripts/verify-report.mjs report.pdf signature.json public-key.pem
import { readFileSync } from "node:fs";
import { sha256, verifyReport } from "../lib/report-signing.mjs";

const [pdfPath, sigPath, keyPath] = process.argv.slice(2);
if (!pdfPath || !sigPath || !keyPath) throw Error("Usage: verify-report.mjs report.pdf signature.json public-key.pem");
const pdf = readFileSync(pdfPath);
const sig = JSON.parse(readFileSync(sigPath, "utf8"));
const hashOk = sha256(pdf) === sig.sha256;
const signatureOk = verifyReport(pdf, sig.signature, readFileSync(keyPath, "utf8"));
console.log(`Report ${sig.id}: file hash ${hashOk ? "matches" : "DOES NOT MATCH"}, signature ${signatureOk ? "valid" : "INVALID"}`);
process.exitCode = hashOk && signatureOk ? 0 : 1;
