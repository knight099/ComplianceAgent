// Read-only AWS IAM check for people who have left.
// Input is what the AWS CLI returns for:
//   aws iam get-account-authorization-details   (users, groups and their policies)
//   aws iam list-access-keys --user-name U      (per mapped leaver)
//   aws iam get-login-profile --user-name U     (console password, per mapped leaver)
// The relay runs those commands with the customer's own read-only credentials, so
// SSO, assumed roles and MFA are handled by the AWS CLI configuration.
import { format, summarize } from "../../lib/leaver-access-contract.mjs";

export function validateMapping(mapping) {
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping))
    throw Error("Supply a JSON object mapping employee IDs to IAM user names");
  const seen = new Set();
  for (const [employee, user] of Object.entries(mapping)) {
    if (typeof user !== "string" || !/^[\w+=,.@-]{1,64}$/.test(user)) throw Error("Invalid IAM user name for " + employee);
    if (seen.has(user)) throw Error("IAM user " + user + " is mapped to two employees");
    seen.add(user);
  }
  return mapping;
}

// details: parsed get-account-authorization-details output or null if it failed.
// credentials: Map userName -> {keys: [{AccessKeyId, Status, CreateDate}] | null, console: true|false|null}
export function auditAwsLeavers(scope, { account, mapping, details, credentials, errors = [] }) {
  validateMapping(mapping);
  if (!/^\d{12}$/.test(account ?? "")) throw Error("Invalid AWS account ID");
  const leavers = scope.employees.filter((e) => e.status === "terminated");
  const users = details ? new Map((details.UserDetailList ?? []).map((u) => [u.UserName, u])) : null;
  const results = leavers.map((employee) => {
    const base = { employeeId: employee.id };
    const name = mapping[employee.id];
    if (!name) return { ...base, decision: "UNKNOWN", reason: "No reviewed IAM user mapping" };
    if (!users) return { ...base, account: name, decision: "UNKNOWN", reason: "IAM users could not be read" };
    const user = users.get(name);
    if (!user) return { ...base, account: name, decision: "NO_ACCESS" };
    const cred = credentials.get(name) ?? { keys: null, console: null };
    const paths = [];
    for (const key of cred.keys ?? [])
      if (key.Status === "Active") paths.push("Active access key …" + String(key.AccessKeyId).slice(-4));
    if (cred.console === true) paths.push("Console password");
    const permissions = [
      ...(user.GroupList ?? []).map((g) => "Group " + g),
      ...(user.AttachedManagedPolicies ?? []).map((p) => "Policy " + p.PolicyName),
      ...(user.UserPolicyList ?? []).map((p) => "Inline policy " + p.PolicyName),
    ];
    if (paths.length) return { ...base, account: name, decision: "ACCESS_RETAINED", paths: [...paths, ...permissions] };
    if (cred.keys === null || cred.console === null)
      return { ...base, account: name, decision: "UNKNOWN", reason: "Could not read this user's credentials" };
    return {
      ...base,
      account: name,
      decision: "NO_ACCESS",
      notes: ["IAM user still exists without active credentials" + (permissions.length ? " (" + permissions.length + " permissions attached)" : "")],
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
      identityCenter: false,
    },
    errors,
    summary: summarize(results),
    results,
  };
}
