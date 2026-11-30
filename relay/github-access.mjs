// Usage: GITHUB_ORG=acme GITHUB_TOKEN=... node relay/github-access.mjs hr-scope.json github-logins.json [hr.csv scope] [--upload]
// Prints a JSON report of GitHub access still held by employees HR marks as terminated.
import { readFile } from "node:fs/promises";
import { readHrInput } from "../connectors/hr/input.mjs";
import { auditGithubLeavers } from "../connectors/github/index.mjs";
import { uploadLeaverReport } from "./leaver-upload.mjs";

const args = process.argv.slice(2);
const upload = args.at(-1) === "--upload";
if (upload) args.pop();
const [hr, mappingPath, scopePath] = args;
if (!hr || !mappingPath)
  throw Error("Supply the HR input, the reviewed employee-to-GitHub-login JSON, and a scope file for CSV input");
const scope = await readHrInput(hr, scopePath);
const mapping = JSON.parse(await readFile(mappingPath, "utf8"));
const report = await auditGithubLeavers(scope, {
  org: process.env.GITHUB_ORG,
  token: process.env.GITHUB_TOKEN,
  mapping,
});
if (upload) console.error("Uploaded", await uploadLeaverReport(report));
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.summary.retained ? 2 : report.summary.unknown ? 3 : 0;
