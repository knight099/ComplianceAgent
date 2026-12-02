import test from "node:test";
import assert from "node:assert/strict";
import { auditAwsLeavers, validateMapping } from "../connectors/aws/index.mjs";
import { validateLeaverReport } from "../lib/leaver-access-contract.mjs";

const scope = {
  hrObserved: "2026-11-30T00:00:00Z",
  employees: [
    { id: "E1", status: "terminated" }, { id: "E2", status: "terminated" },
    { id: "E3", status: "terminated" }, { id: "E4", status: "terminated" },
    { id: "E5", status: "terminated" }, { id: "E6", status: "active" },
  ],
};
const mapping = { E1: "jordan.lee", E2: "sam.p", E3: "gone.user", E4: "maria.g", E6: "alex" };
const details = {
  UserDetailList: [
    { UserName: "jordan.lee", GroupList: ["Finance"], AttachedManagedPolicies: [{ PolicyName: "PayrollReader" }] },
    { UserName: "sam.p", GroupList: [] },
    { UserName: "maria.g" },
    { UserName: "alex" },
  ],
};
const credentials = new Map([
  ["jordan.lee", { keys: [{ AccessKeyId: "AKIAEXAMPLE1234", Status: "Active" }], console: true }],
  ["sam.p", { keys: [{ AccessKeyId: "AKIAOLD", Status: "Inactive" }], console: false }],
  ["maria.g", { keys: null, console: false }],
]);

test("reports usable credentials, dormant users, missing users and unknowns", () => {
  const r = auditAwsLeavers(scope, { account: "123456789012", mapping, details, credentials });
  validateLeaverReport(r);
  const by = Object.fromEntries(r.results.map((x) => [x.employeeId, x]));
  assert.equal(by.E1.decision, "ACCESS_RETAINED");
  assert.deepEqual(by.E1.paths, ["Active access key …1234", "Console password", "Group Finance", "Policy PayrollReader"]);
  assert.equal(by.E2.decision, "NO_ACCESS");
  assert.match(by.E2.notes[0], /still exists/);
  assert.equal(by.E3.decision, "NO_ACCESS");
  assert.equal(by.E4.decision, "UNKNOWN", "unreadable keys are never treated as no access");
  assert.equal(by.E5.decision, "UNKNOWN");
  assert.equal(by.E6, undefined);
  assert.equal(r.coverage.credentials, false);
  assert.ok(!JSON.stringify(r).includes("AKIAEXAMPLE1234"), "full key IDs are not stored");
});

test("failed IAM read makes every mapped leaver UNKNOWN", () => {
  const r = auditAwsLeavers(scope, { account: "123456789012", mapping, details: null, credentials: new Map(), errors: ["denied"] });
  assert.ok(r.results.every((x) => x.decision === "UNKNOWN"));
  assert.throws(() => validateMapping({ a: "x", b: "x" }), /two employees/);
  assert.throws(() => auditAwsLeavers(scope, { account: "12", mapping, details, credentials }), /account/);
});

test("Identity Center, assumable roles and S3 bucket policies", async () => {
  const { auditAwsLeavers, parseAccountKey } = await import("../connectors/aws/index.mjs");
  const arn = "arn:aws:iam::123456789012:user/jordan.lee";
  const scope2 = { employees: [{ id: "E1", status: "terminated" }, { id: "E2", status: "terminated" }, { id: "E3", status: "terminated" }] };
  const mapping2 = { E1: { iamUser: "jordan.lee", ssoUser: "jordan@corp" }, E2: { ssoUser: "sam@corp" }, E3: { ssoUser: "gone@corp" } };
  const details2 = {
    UserDetailList: [{ UserName: "jordan.lee", Arn: arn }],
    RoleDetailList: [
      { RoleName: "PayrollAdmin", AssumeRolePolicyDocument: encodeURIComponent(JSON.stringify({ Statement: [{ Effect: "Allow", Principal: { AWS: arn } }] })) },
      { RoleName: "Other", AssumeRolePolicyDocument: { Statement: [{ Effect: "Allow", Principal: { AWS: "arn:aws:iam::123456789012:root" } }] } },
    ],
  };
  const buckets = new Map([["payroll-exports", { Statement: [{ Effect: "Allow", Principal: { AWS: [arn] } }] }], ["public-site", {}]]);
  const sso = new Map([
    ["jordan@corp", { exists: true, groups: ["Finance"], assignments: [{ account: "123456789012", permissionSet: "ReadOnly", via: "Finance" }] }],
    ["sam@corp", { exists: true, groups: [], assignments: [] }],
    ["gone@corp", { exists: false, groups: [], assignments: [] }],
  ]);
  const credentials2 = new Map([["jordan.lee", { keys: [], console: false }]]);
  const r = auditAwsLeavers(scope2, { account: "123456789012", mapping: mapping2, details: details2, credentials: credentials2, buckets, sso });
  validateLeaverReport(r);
  const by = Object.fromEntries(r.results.map((x) => [x.employeeId, x]));
  assert.equal(by.E1.decision, "ACCESS_RETAINED", "SSO assignment alone keeps access");
  assert.equal(by.E1.account, "iam/jordan.lee+sso/jordan@corp");
  assert.deepEqual(by.E1.paths, ["SSO access to account 123456789012 as ReadOnly via group Finance", "Can assume role PayrollAdmin", "Named in S3 bucket policy payroll-exports", "Identity Center group Finance"]);
  assert.equal(by.E2.decision, "NO_ACCESS");
  assert.match(by.E2.notes[0], /still exists/);
  assert.equal(by.E3.decision, "NO_ACCESS");
  assert.equal(r.coverage.identityCenter, true);
  const unchecked = auditAwsLeavers(scope2, { account: "123456789012", mapping: mapping2, details: details2, credentials: credentials2 });
  assert.equal(unchecked.results.find((x) => x.employeeId === "E2").decision, "UNKNOWN", "SSO users are never cleared without checking Identity Center");
  assert.deepEqual(parseAccountKey("iam/a+sso/b@c"), { iamUser: "a", ssoUser: "b@c" });
  assert.deepEqual(parseAccountKey("legacy.user"), { iamUser: "legacy.user" });
});

test("executor removes Identity Center assignments and group memberships, never the user", async () => {
  const { executeRemoval } = await import("../connectors/remove-access.mjs");
  const ran = [];
  const run = async (args) => {
    ran.push(args.slice(0, 2).join(" "));
    if (args[1] === "get-caller-identity") return { Account: "123456789012" };
    if (args[1] === "list-instances") return { Instances: [{ IdentityStoreId: "d-1", InstanceArn: "arn:sso:1" }] };
    if (args[1] === "get-user-id") return { UserId: "u-1" };
    if (args[1] === "list-account-assignments-for-principal") return { AccountAssignments: [{ AccountId: "123456789012", PermissionSetArn: "arn:ps/ReadOnly" }] };
    if (args[1] === "list-group-memberships-for-member") return { GroupMemberships: [{ MembershipId: "m-1" }] };
    return {};
  };
  const detail = await executeRemoval({ action: "aws.disable_credentials", source: "aws:123456789012", account: "sso/jordan@corp" }, {}, { run });
  assert.equal(detail, "removed SSO assignment to account 123456789012; removed from an Identity Center group");
  assert.ok(ran.includes("sso-admin delete-account-assignment") && ran.includes("identitystore delete-group-membership"));
  assert.ok(!ran.some((r) => /delete-user/.test(r)));
});

test("other IAM credentials count as retained access; the deny-all policy closes every path", async () => {
  const { DENY_ALL_POLICY, denyAllDocument } = await import("../connectors/aws/index.mjs");
  const s = { hrObserved: "2026-11-30T00:00:00Z", employees: [{ id: "E1", status: "terminated" }, { id: "E2", status: "terminated" }, { id: "E3", status: "terminated" }] };
  const map = { E1: "dev.one", E2: "dev.two", E3: "dev.three" };
  const arn = (u) => "arn:aws:iam::123456789012:user/" + u;
  const d = {
    UserDetailList: [
      { UserName: "dev.one", Arn: arn("dev.one") },
      // Locked: deny-all in place, so the leftover SSH key and the assumable role do not count.
      { UserName: "dev.two", Arn: arn("dev.two"), UserPolicyList: [{ PolicyName: DENY_ALL_POLICY, PolicyDocument: encodeURIComponent(denyAllDocument) }] },
      // A policy with the right name but a condition is not a full lock.
      { UserName: "dev.three", Arn: arn("dev.three"), UserPolicyList: [{ PolicyName: DENY_ALL_POLICY, PolicyDocument: { Statement: [{ Effect: "Deny", Action: "*", Resource: "*", Condition: { Bool: { "aws:MultiFactorAuthPresent": "false" } } }] } }] },
    ],
    RoleDetailList: [{ RoleName: "Payroll", AssumeRolePolicyDocument: { Statement: [{ Effect: "Allow", Principal: { AWS: [arn("dev.one"), arn("dev.two")] } }] } }],
  };
  const creds = new Map([
    ["dev.one", { keys: [], console: false, serviceCredentials: [{ ServiceName: "codecommit.amazonaws.com", Status: "Active" }], sshKeys: [], signingCertificates: [{ CertificateId: "CERT9999", Status: "Active" }] }],
    ["dev.two", { keys: [], console: false, serviceCredentials: [], sshKeys: [{ SSHPublicKeyId: "APKA4321", Status: "Active" }], signingCertificates: [] }],
    ["dev.three", { keys: [], console: false, serviceCredentials: null, sshKeys: [], signingCertificates: [] }],
  ]);
  const r = auditAwsLeavers(s, { account: "123456789012", mapping: map, details: d, credentials: creds });
  validateLeaverReport(r);
  const by = Object.fromEntries(r.results.map((x) => [x.employeeId, x]));
  assert.equal(by.E1.decision, "ACCESS_RETAINED");
  assert.deepEqual(by.E1.paths, ["Active service credential for codecommit.amazonaws.com", "Active signing certificate …9999", "Can assume role Payroll"]);
  assert.equal(by.E2.decision, "NO_ACCESS", "the deny-all policy blocks the leftover SSH key and the role");
  assert.ok(by.E2.notes.some((n) => /maximum session duration/.test(n)), "earlier role sessions are called out");
  assert.equal(by.E3.decision, "UNKNOWN", "a conditional deny is not a lock, and unreadable service credentials stay unknown");
});

test("S3 protection: default encryption and public access block per bucket", async () => {
  const { bucketProtection } = await import("../connectors/aws/storage.mjs");
  const err = (code) => Object.assign(Error("failed"), { stderr: "An error occurred (" + code + ")" });
  const aws = async (svc, op, flag, bucket) => {
    if (op === "get-bucket-encryption") {
      if (bucket === "kms") return { ServerSideEncryptionConfiguration: { Rules: [{ ApplyServerSideEncryptionByDefault: { SSEAlgorithm: "aws:kms" } }] } };
      if (bucket === "plain") throw err("ServerSideEncryptionConfigurationNotFoundError");
      if (bucket === "denied") throw err("AccessDenied");
      return { ServerSideEncryptionConfiguration: { Rules: [{ ApplyServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" } }] } };
    }
    if (bucket === "kms") return { PublicAccessBlockConfiguration: { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true } };
    if (bucket === "plain") throw err("NoSuchPublicAccessBlockConfiguration");
    if (bucket === "denied") throw err("AccessDenied");
    return { PublicAccessBlockConfiguration: { BlockPublicAcls: true, IgnorePublicAcls: false, BlockPublicPolicy: true, RestrictPublicBuckets: true } };
  };
  const rows = await bucketProtection(["kms", "plain", "denied", "s3"], aws);
  assert.deepEqual(rows, [
    { bucket: "kms", encryption: "SSE-KMS", kms: true, publicAccessBlocked: true },
    { bucket: "plain", encryption: "none", kms: false, publicAccessBlocked: false },
    { bucket: "denied", encryption: "unknown", kms: false, publicAccessBlocked: null },
    { bucket: "s3", encryption: "SSE-S3", kms: false, publicAccessBlocked: false },
  ]);
});
