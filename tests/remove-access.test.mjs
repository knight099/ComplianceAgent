import test from "node:test";
import assert from "node:assert/strict";
import { executeRemoval } from "../connectors/remove-access.mjs";
import { auditEntraLeavers } from "../connectors/entra/leavers.mjs";
import { validateLeaverReport } from "../lib/leaver-access-contract.mjs";

function http(routes) {
  const calls = [];
  const send = async (url, init) => {
    const key = init.method + " " + url.pathname;
    calls.push(key);
    if (key === "GET /orgs/acme/repos") return Response.json(routes.repos ?? []);
    if (key.startsWith("GET /repos/acme/") && key.endsWith("/invitations")) return Response.json(routes.invitations ?? []);
    const status = routes[key] ?? 404;
    return new Response(status === 204 ? null : "{}", { status });
  };
  return { send, calls };
}

test("GitHub: removes membership and collaborator access, tolerates already-removed", async () => {
  const work = { action: "github.remove_member", source: "github:acme", account: "jordan-lee" };
  const a = http({ "GET /orgs/acme/memberships/jordan-lee": 200, "DELETE /orgs/acme/members/jordan-lee": 204, "DELETE /orgs/acme/outside_collaborators/jordan-lee": 404 });
  assert.match(await executeRemoval(work, { token: "t" }, { send: a.send }), /removed organization membership/);
  const withInvite = http({ repos: [{ name: "payroll" }], invitations: [{ id: 7, invitee: { login: "Jordan-Lee" } }], "DELETE /repos/acme/payroll/invitations/7": 204 });
  assert.equal(await executeRemoval(work, { token: "t" }, { send: withInvite.send }), "cancelled invitation to payroll");
  const b = http({});
  assert.equal(await executeRemoval(work, { token: "t" }, { send: b.send }), "no access found at execution time");
  assert.ok(!b.calls.some((c) => c.startsWith("DELETE /orgs/acme/members")), "no delete when not a member");
  const c = http({ "GET /orgs/acme/memberships/jordan-lee": 200, "DELETE /orgs/acme/members/jordan-lee": 403 });
  await assert.rejects(executeRemoval(work, { token: "t" }, { send: c.send }), /HTTP 403/);
  await assert.rejects(executeRemoval({ ...work, account: "bad/../x" }, { token: "t" }, { send: a.send }), /Invalid/);
});

test("AWS: checks the account, deactivates every credential and adds the deny-all policy", async () => {
  const work = { action: "aws.disable_credentials", source: "aws:123456789012", account: "jordan.lee" };
  const ran = [];
  const run = async (args) => {
    ran.push(args.join(" "));
    if (args[1] === "get-caller-identity") return { Account: "123456789012" };
    if (args[1] === "list-access-keys") return { AccessKeyMetadata: [{ AccessKeyId: "AKIA1111", Status: "Active" }, { AccessKeyId: "AKIA2222", Status: "Inactive" }] };
    if (args[1] === "list-service-specific-credentials") return { ServiceSpecificCredentials: [{ ServiceSpecificCredentialId: "ACCA5555", ServiceName: "codecommit.amazonaws.com", Status: "Active" }] };
    if (args[1] === "list-ssh-public-keys") return { SSHPublicKeys: [{ SSHPublicKeyId: "APKA6666", Status: "Active" }] };
    if (args[1] === "list-signing-certificates") return { Certificates: [{ CertificateId: "CERT7777", Status: "Inactive" }] };
    return {};
  };
  const detail = await executeRemoval(work, {}, { run });
  assert.equal(detail, "deactivated access key …1111; removed console password; deactivated service credential …5555; deactivated SSH key …6666; added the ComplyOSLeaverDenyAll policy");
  assert.ok(ran.includes("iam update-service-specific-credential --user-name jordan.lee --service-specific-credential-id ACCA5555 --status Inactive"));
  assert.ok(ran.includes("iam update-ssh-public-key --user-name jordan.lee --ssh-public-key-id APKA6666 --status Inactive"));
  assert.ok(!ran.some((r) => r.includes("CERT7777")), "inactive certificates are left alone");
  const deny = ran.find((r) => r.startsWith("iam put-user-policy"));
  assert.match(deny, /--policy-name ComplyOSLeaverDenyAll --policy-document .*"Effect":"Deny","Action":"\*","Resource":"\*"/);
  assert.ok(ran.includes("iam update-access-key --user-name jordan.lee --access-key-id AKIA1111 --status Inactive"));
  assert.ok(!ran.some((r) => r.includes("AKIA2222")), "inactive keys are left alone");
  assert.ok(!ran.some((r) => /delete-user|delete-access-key/.test(r)), "nothing is deleted");
  const wrongAccount = async (args) => (args[1] === "get-caller-identity" ? { Account: "999999999999" } : {});
  await assert.rejects(executeRemoval(work, {}, { run: wrongAccount }), /different AWS account/);
});

test("Entra: disables the account and revokes sessions", async () => {
  const id = "11111111-2222-3333-4444-555555555555";
  const work = { action: "entra.disable_account", source: "entra:contoso", account: id };
  const ok = http({ ["PATCH /v1.0/users/" + id]: 204, ["POST /v1.0/users/" + id + "/revokeSignInSessions"]: 200 });
  assert.equal(await executeRemoval(work, { token: "t" }, { send: ok.send }), "disabled the account; revoked sign-in sessions");
  await assert.rejects(executeRemoval(work, { token: "t" }, { send: http({}).send }), /HTTP 404/);
  await assert.rejects(executeRemoval({ ...work, action: "drop.everything" }, {}, {}), /Unsupported/);
});

test("Entra leaver check: enabled, disabled, missing, duplicate and unreadable", async () => {
  const scope = { hrObserved: "2026-11-30T00:00:00Z", employees: ["E1", "E2", "E3", "E4"].map((id) => ({ id, status: "terminated" })).concat([{ id: "E5", status: "active" }]) };
  const page = { value: [
    { id: "a1", employeeId: "E1", accountEnabled: true },
    { id: "a2", employeeId: "E2", accountEnabled: false },
    { id: "a4", employeeId: "E4", accountEnabled: true }, { id: "a5", employeeId: "E4", accountEnabled: false },
    { id: "a6", employeeId: "E5", accountEnabled: true },
  ] };
  const r = await auditEntraLeavers(scope, { token: "t", tenant: "contoso" }, async () => Response.json(page));
  validateLeaverReport(r);
  assert.deepEqual(r.results.map((x) => x.decision), ["ACCESS_RETAINED", "NO_ACCESS", "UNKNOWN", "UNKNOWN"]);
  const down = await auditEntraLeavers(scope, { token: "t", tenant: "contoso" }, async () => new Response("", { status: 503 }));
  assert.ok(down.results.every((x) => x.decision === "UNKNOWN"));
});
