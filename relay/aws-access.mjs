// Usage: AWS_ACCOUNT_ID=123456789012 node relay/aws-access.mjs hr-scope.json aws-identities.json [hr.csv scope] [--sso] [--s3] [--upload]
// Uses the AWS CLI with the relay host's read-only credentials (profile, SSO or role).
// IAM: iam:GetAccountAuthorizationDetails, iam:ListAccessKeys, iam:GetLoginProfile,
//      iam:ListServiceSpecificCredentials, iam:ListSSHPublicKeys, iam:ListSigningCertificates
// --sso (IAM Identity Center): sso:ListInstances, sso:ListAccountAssignmentsForPrincipal,
//        identitystore:GetUserId, identitystore:ListGroupMembershipsForMember, identitystore:DescribeGroup
// --s3: s3:ListAllMyBuckets, s3:GetBucketPolicy, s3:GetEncryptionConfiguration, s3:GetBucketPublicAccessBlock
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { readHrInput } from "../connectors/hr/input.mjs";
import { bucketProtection } from "../connectors/aws/storage.mjs";
import { auditAwsLeavers, normalizeMapping } from "../connectors/aws/index.mjs";
import { uploadLeaverReport } from "./leaver-upload.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["RELAY_TOKEN"]);

const run = promisify(execFile);
const flags = new Set(process.argv.slice(2).filter((a) => a.startsWith("--")));
const [hr, mappingPath, scopePath] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!hr || !mappingPath) throw Error("Supply the HR input and the reviewed employee-to-AWS-identity JSON");
const scope = await readHrInput(hr, scopePath);
const mapping = normalizeMapping(JSON.parse(await readFile(mappingPath, "utf8")));
const aws = async (...a) => JSON.parse((await run("aws", [...a, "--output", "json"], { timeout: 120000, maxBuffer: 256 * 1024 * 1024 })).stdout || "{}");
const firstLine = (e) => String(e.stderr || e.message).split("\n").find(Boolean)?.slice(0, 300) ?? "failed";
const missing = (e) => /NoSuchEntity|ResourceNotFound|NoSuchBucketPolicy/.test(String(e.stderr ?? e.message));

const errors = [];
const leavers = scope.employees.filter((e) => e.status === "terminated" && mapping[e.id]).map((e) => mapping[e.id]);

let details = null;
try {
  details = await aws("iam", "get-account-authorization-details", "--filter", "User", "Role");
} catch (e) {
  errors.push("get-account-authorization-details failed: " + firstLine(e));
}
const credentials = new Map();
for (const { iamUser } of leavers) {
  if (!iamUser || !details?.UserDetailList?.some((x) => x.UserName === iamUser)) continue;
  const entry = { keys: null, console: null };
  try { entry.keys = (await aws("iam", "list-access-keys", "--user-name", iamUser)).AccessKeyMetadata ?? []; }
  catch { errors.push("list-access-keys failed for one user"); }
  try { await aws("iam", "get-login-profile", "--user-name", iamUser); entry.console = true; }
  catch (e) { if (missing(e)) entry.console = false; else errors.push("get-login-profile failed for one user"); }
  // Other credentials an IAM user can hold (CodeCommit/Keyspaces, SSH, X.509 signing).
  for (const [field, args, key] of [
    ["serviceCredentials", ["list-service-specific-credentials"], "ServiceSpecificCredentials"],
    ["sshKeys", ["list-ssh-public-keys"], "SSHPublicKeys"],
    ["signingCertificates", ["list-signing-certificates"], "Certificates"],
  ]) {
    try { entry[field] = (await aws("iam", ...args, "--user-name", iamUser))[key] ?? []; }
    catch { entry[field] = null; errors.push(args[0] + " failed for one user"); }
  }
  credentials.set(iamUser, entry);
}

let buckets = null;
let storage = null;
const coverageExtra = {};
if (flags.has("--s3")) {
  buckets = new Map();
  try {
    const list = (await aws("s3api", "list-buckets")).Buckets ?? [];
    coverageExtra.s3Complete = list.length <= 1000;
    for (const { Name } of list.slice(0, 1000)) {
      try { buckets.set(Name, JSON.parse((await aws("s3api", "get-bucket-policy", "--bucket", Name)).Policy)); }
      catch (e) { buckets.set(Name, missing(e) ? {} : null); if (!missing(e)) coverageExtra.s3Complete = false; }
    }
    storage = await bucketProtection(list.slice(0, 1000).map((b) => b.Name), aws);
  } catch (e) {
    errors.push("list-buckets failed: " + firstLine(e));
    buckets = null;
  }
}

let sso = null;
if (flags.has("--sso")) {
  try {
    const instance = (await aws("sso-admin", "list-instances")).Instances?.[0];
    if (!instance) throw Error("No IAM Identity Center instance found");
    const store = instance.IdentityStoreId, arn = instance.InstanceArn;
    sso = new Map();
    const groupNames = new Map();
    const assignmentsFor = async (type, id, via) =>
      ((await aws("sso-admin", "list-account-assignments-for-principal", "--instance-arn", arn, "--principal-id", id, "--principal-type", type)).AccountAssignments ?? [])
        .map((a) => ({ account: a.AccountId, permissionSet: String(a.PermissionSetArn).split("/").pop(), via }));
    for (const { ssoUser } of leavers) {
      if (!ssoUser) continue;
      try {
        let userId;
        try {
          userId = (await aws("identitystore", "get-user-id", "--identity-store-id", store, "--alternate-identifier",
            JSON.stringify({ UniqueAttribute: { AttributePath: "userName", AttributeValue: ssoUser } }))).UserId;
        } catch (e) {
          if (missing(e)) { sso.set(ssoUser, { exists: false, groups: [], assignments: [] }); continue; }
          throw e;
        }
        const memberships = (await aws("identitystore", "list-group-memberships-for-member", "--identity-store-id", store,
          "--member-id", JSON.stringify({ UserId: userId }))).GroupMemberships ?? [];
        const groups = [];
        const assignments = await assignmentsFor("USER", userId, null);
        for (const m of memberships) {
          if (!groupNames.has(m.GroupId))
            groupNames.set(m.GroupId, (await aws("identitystore", "describe-group", "--identity-store-id", store, "--group-id", m.GroupId)).DisplayName ?? m.GroupId);
          const name = groupNames.get(m.GroupId);
          groups.push(name);
          assignments.push(...(await assignmentsFor("GROUP", m.GroupId, name)));
        }
        sso.set(ssoUser, { exists: true, groups, assignments });
      } catch (e) {
        sso.set(ssoUser, null);
        errors.push("Identity Center read failed for one user: " + firstLine(e));
      }
    }
  } catch (e) {
    errors.push("Identity Center: " + firstLine(e));
    sso = null;
  }
}

const report = auditAwsLeavers(scope, { account: process.env.AWS_ACCOUNT_ID, mapping, details, credentials, buckets, sso, errors, coverageExtra, storage });
if (flags.has("--upload")) console.error("Uploaded", await uploadLeaverReport(report));
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.summary.retained ? 2 : report.summary.unknown ? 3 : 0;
