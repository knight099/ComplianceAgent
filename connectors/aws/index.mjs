// Read-only AWS IAM check for people who have left.
// Input is what the AWS CLI returns for:
//   aws iam get-account-authorization-details   (users, groups and their policies)
//   aws iam list-access-keys --user-name U      (per mapped leaver)
//   aws iam get-login-profile --user-name U     (console password, per mapped leaver)
// The relay runs those commands with the customer's own read-only credentials, so
// SSO, assumed roles and MFA are handled by the AWS CLI configuration.
import { format, summarize } from "../../lib/leaver-access-contract.mjs";

// Mapping values: "iam.user" or {"iamUser": "iam.user", "ssoUser": "identity-center-user"}.
export function normalizeMapping(mapping) {
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping))
    throw Error("Supply a JSON object mapping employee IDs to AWS identities");
  const out = {};
  const seen = new Set();
  for (const [employee, value] of Object.entries(mapping)) {
    const entry = typeof value === "string" ? { iamUser: value } : value;
    if (!entry || typeof entry !== "object") throw Error("Invalid AWS mapping for " + employee);
    const { iamUser, ssoUser } = entry;
    if (iamUser !== undefined && (typeof iamUser !== "string" || !/^[\w+=,.@-]{1,64}$/.test(iamUser)))
      throw Error("Invalid IAM user name for " + employee);
    if (ssoUser !== undefined && (typeof ssoUser !== "string" || !/^[\w+=,.@-]{1,128}$/.test(ssoUser)))
      throw Error("Invalid Identity Center user name for " + employee);
    if (!iamUser && !ssoUser) throw Error("Mapping for " + employee + " names no AWS identity");
    for (const key of [iamUser && "iam/" + iamUser, ssoUser && "sso/" + ssoUser].filter(Boolean)) {
      if (seen.has(key)) throw Error(key.slice(4) + " is mapped to two employees");
      seen.add(key);
    }
    out[employee] = { iamUser, ssoUser };
  }
  return out;
}
export const validateMapping = normalizeMapping;

// "iam/<user>", "sso/<user>" or both joined with "+"; parsed again by the executor.
export function accountKey({ iamUser, ssoUser }) {
  return [iamUser && "iam/" + iamUser, ssoUser && "sso/" + ssoUser].filter(Boolean).join("+");
}
export function parseAccountKey(key) {
  const out = {};
  for (const part of String(key).split("+")) {
    if (part.startsWith("iam/")) out.iamUser = part.slice(4);
    else if (part.startsWith("sso/")) out.ssoUser = part.slice(4);
    else if (/^[\w+=,.@-]{1,64}$/.test(part)) out.iamUser = part; // reports before Identity Center support
    else throw Error("Invalid AWS account reference");
  }
  return out;
}

// Inline policy the removal executor puts on a leaver's IAM user: deny everything. It blocks
// every remaining path at once (role assumption, session tokens, credentials missed elsewhere)
// and is reversible by deleting the policy.
export const DENY_ALL_POLICY = "ComplyOSLeaverDenyAll";
export const denyAllDocument = JSON.stringify({ Version: "2012-10-17", Statement: [{ Sid: "ComplyOSLeaver", Effect: "Deny", Action: "*", Resource: "*" }] });
const isDenyAll = (p) => {
  if (p?.PolicyName !== DENY_ALL_POLICY) return false;
  try {
    const d = typeof p.PolicyDocument === "string" ? JSON.parse(decodeURIComponent(p.PolicyDocument)) : p.PolicyDocument;
    return [d?.Statement].flat().some((st) => st?.Effect === "Deny" && [st.Action].flat().includes("*") && [st.Resource].flat().includes("*") && !st.Condition);
  } catch {
    return false;
  }
};

const principalsOf = (doc) => {
  try {
    const d = typeof doc === "string" ? JSON.parse(decodeURIComponent(doc)) : doc;
    return (Array.isArray(d?.Statement) ? d.Statement : [d?.Statement])
      .filter((st) => st && st.Effect === "Allow")
      .flatMap((st) => [st.Principal?.AWS ?? []].flat());
  } catch {
    return [];
  }
};

// details: get-account-authorization-details output (users and roles) or null if it failed.
// credentials: Map userName -> {keys: [...] | null, console: true|false|null,
//   serviceCredentials?, sshKeys?, signingCertificates?: [...] | null (unreadable) | undefined (not checked)}
// buckets: Map bucketName -> policy document | null (unreadable), or null when S3 was not checked.
// sso: Map ssoUser -> {exists, groups: [name], assignments: [{account, permissionSet, via}]} | null (unreadable),
//      or null when Identity Center was not checked.
export function auditAwsLeavers(scope, { account, mapping, details, credentials, buckets = null, sso = null, errors = [], coverageExtra = {}, storage = null }) {
  const map = normalizeMapping(mapping);
  if (!/^\d{12}$/.test(account ?? "")) throw Error("Invalid AWS account ID");
  const leavers = scope.employees.filter((e) => e.status === "terminated");
  const users = details ? new Map((details.UserDetailList ?? []).map((u) => [u.UserName, u])) : null;
  const roles = details?.RoleDetailList ?? [];
  const results = leavers.map((employee) => {
    const base = { employeeId: employee.id };
    const ids = map[employee.id];
    if (!ids) return { ...base, decision: "UNKNOWN", reason: "No reviewed AWS identity mapping" };
    const key = accountKey(ids);
    const retained = [];
    const permissions = [];
    const unknown = [];
    let anything = false;
    if (ids.iamUser) {
      if (!users) unknown.push("IAM users could not be read");
      else {
        const user = users.get(ids.iamUser);
        if (user) {
          anything = true;
          const arn = user.Arn ?? `arn:aws:iam::${account}:user/${ids.iamUser}`;
          const cred = credentials.get(ids.iamUser) ?? { keys: null, console: null };
          const locked = (user.UserPolicyList ?? []).some(isDenyAll);
          const active = [];
          for (const k of cred.keys ?? []) if (k.Status === "Active") active.push("Active access key …" + String(k.AccessKeyId).slice(-4));
          if (cred.console === true) active.push("Console password");
          for (const c of cred.serviceCredentials ?? []) if (c.Status === "Active") active.push("Active service credential for " + c.ServiceName);
          for (const k of cred.sshKeys ?? []) if (k.Status === "Active") active.push("Active SSH key …" + String(k.SSHPublicKeyId).slice(-4));
          for (const c of cred.signingCertificates ?? []) if (c.Status === "Active") active.push("Active signing certificate …" + String(c.CertificateId).slice(-4));
          // With the deny-all policy in place, a credential left behind can no longer do anything.
          if (locked) {
            if (active.length) permissions.push(...active.map((a) => a + " (blocked by " + DENY_ALL_POLICY + ")"));
          } else retained.push(...active);
          if (cred.keys === null || cred.console === null) unknown.push("Could not read the IAM user's credentials");
          for (const [k, label] of [["serviceCredentials", "service credentials"], ["sshKeys", "SSH keys"], ["signingCertificates", "signing certificates"]])
            if (cred[k] === null && !locked) unknown.push("Could not read the IAM user's " + label);
          if (locked) permissions.push("Locked by the " + DENY_ALL_POLICY + " policy");
          permissions.push(
            ...(user.GroupList ?? []).map((g) => "Group " + g),
            ...(user.AttachedManagedPolicies ?? []).map((p) => "Policy " + p.PolicyName),
            ...(user.UserPolicyList ?? []).filter((p) => !isDenyAll(p)).map((p) => "Inline policy " + p.PolicyName),
            ...roles.filter((r) => principalsOf(r.AssumeRolePolicyDocument).includes(arn)).map((r) => "Can assume role " + r.RoleName),
          );
          if (buckets) for (const [bucket, policy] of buckets) if (policy && principalsOf(policy).includes(arn)) permissions.push("Named in S3 bucket policy " + bucket);
        }
      }
    }
    if (ids.ssoUser) {
      if (!sso) unknown.push("Identity Center was not checked");
      else {
        const u = sso.get(ids.ssoUser);
        if (u === null || u === undefined) unknown.push("Identity Center user could not be read");
        else if (u.exists) {
          anything = true;
          for (const a of u.assignments) retained.push("SSO access to account " + a.account + " as " + a.permissionSet + (a.via ? " via group " + a.via : ""));
          permissions.push(...u.groups.map((g) => "Identity Center group " + g));
        }
      }
    }
    if (retained.length) return { ...base, account: key, decision: "ACCESS_RETAINED", paths: [...retained, ...permissions] };
    if (unknown.length) return { ...base, account: key, decision: "UNKNOWN", reason: unknown.join("; ") };
    return {
      ...base, account: key, decision: "NO_ACCESS",
      ...(anything ? { notes: [
        "AWS identity still exists without usable credentials or account assignments" + (permissions.length ? " (" + permissions.length + " permissions attached)" : ""),
        "Role sessions issued before the removal stay valid until they expire (the role's maximum session duration)",
      ] } : {}),
    };
  });
  return {
    format,
    system: "aws",
    source: "aws:" + account,
    hrObserved: scope.hrObserved ?? null,
    observedAt: new Date().toISOString(),
    coverage: {
      iamUsers: Boolean(details),
      credentials: [...credentials.values()].every((c) => c.keys !== null && c.console !== null),
      identityCenter: sso !== null,
      s3BucketPolicies: buckets !== null,
      ...coverageExtra,
    },
    errors,
    summary: summarize(results),
    results,
    // S3 protection (default encryption and public access block), when --s3 was used.
    ...(storage ? { storage } : {}),
  };
}
