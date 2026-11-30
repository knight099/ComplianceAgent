// Usage: AWS_ACCOUNT_ID=123456789012 node relay/aws-access.mjs hr-scope.json iam-users.json [hr.csv scope] [--upload]
// Uses the AWS CLI with the relay host's read-only credentials (profile, SSO or role).
// Required IAM permissions: iam:GetAccountAuthorizationDetails, iam:ListAccessKeys, iam:GetLoginProfile.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { readHrInput } from "../connectors/hr/input.mjs";
import { auditAwsLeavers, validateMapping } from "../connectors/aws/index.mjs";
import { uploadLeaverReport } from "./leaver-upload.mjs";

const run = promisify(execFile);
const args = process.argv.slice(2);
const upload = args.at(-1) === "--upload";
if (upload) args.pop();
const [hr, mappingPath, scopePath] = args;
if (!hr || !mappingPath) throw Error("Supply the HR input and the reviewed employee-to-IAM-user JSON");
const scope = await readHrInput(hr, scopePath);
const mapping = validateMapping(JSON.parse(await readFile(mappingPath, "utf8")));
const aws = async (...a) => JSON.parse((await run("aws", [...a, "--output", "json"], { timeout: 120000, maxBuffer: 256 * 1024 * 1024 })).stdout || "{}");

const errors = [];
let details = null;
try {
  details = await aws("iam", "get-account-authorization-details", "--filter", "User");
} catch (e) {
  errors.push("get-account-authorization-details failed: " + String(e.stderr || e.message).split("\n")[0].slice(0, 300));
}
const leaverUsers = scope.employees
  .filter((e) => e.status === "terminated" && mapping[e.id])
  .map((e) => mapping[e.id])
  .filter((u) => details?.UserDetailList?.some((x) => x.UserName === u));
const credentials = new Map();
for (const user of leaverUsers) {
  const entry = { keys: null, console: null };
  try {
    entry.keys = (await aws("iam", "list-access-keys", "--user-name", user)).AccessKeyMetadata ?? [];
  } catch (e) {
    errors.push("list-access-keys failed for one user");
  }
  try {
    await aws("iam", "get-login-profile", "--user-name", user);
    entry.console = true;
  } catch (e) {
    if (/NoSuchEntity/.test(String(e.stderr))) entry.console = false;
    else errors.push("get-login-profile failed for one user");
  }
  credentials.set(user, entry);
}
const report = auditAwsLeavers(scope, { account: process.env.AWS_ACCOUNT_ID, mapping, details, credentials, errors });
if (upload) console.error("Uploaded", await uploadLeaverReport(report));
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.summary.retained ? 2 : report.summary.unknown ? 3 : 0;
