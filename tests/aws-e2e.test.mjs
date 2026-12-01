import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeRemoval } from "../connectors/remove-access.mjs";

const exec = promisify(execFile);

// A stateful stand-in for the AWS CLI: the real relay check and the real removal executor run
// against it, so the independent re-check is shown to cover the same paths the removal closes.
const fakeAws = String.raw`#!/usr/bin/env node
const fs = require("fs");
const file = process.env.FAKE_AWS_STATE;
const s = JSON.parse(fs.readFileSync(file, "utf8"));
const a = process.argv.slice(2).filter((x, i, all) => x !== "--output" && all[i - 1] !== "--output");
const val = (f) => a[a.indexOf(f) + 1];
const out = (o) => { process.stdout.write(JSON.stringify(o)); fs.writeFileSync(file, JSON.stringify(s)); process.exit(0); };
const fail = (m) => { process.stderr.write("An error occurred (" + m + ")"); process.exit(254); };
const [svc, cmd] = a;
const u = s.users[val("--user-name")];
if (svc === "sts") out({ Account: s.account });
if (cmd === "get-account-authorization-details") out({
  UserDetailList: Object.entries(s.users).map(([n, x]) => ({ UserName: n, Arn: "arn:aws:iam::" + s.account + ":user/" + n,
    UserPolicyList: x.policies.map((p) => ({ PolicyName: p.name, PolicyDocument: encodeURIComponent(p.doc) })) })),
  RoleDetailList: s.roles });
if (!u) fail("NoSuchEntity");
const setStatus = (list, idField, id) => { const x = u[list].find((i) => i[idField] === id); if (!x) fail("NoSuchEntity"); x.Status = val("--status"); out({}); };
switch (cmd) {
  case "list-access-keys": out({ AccessKeyMetadata: u.keys });
  case "get-login-profile": u.console ? out({ LoginProfile: {} }) : fail("NoSuchEntity");
  case "list-service-specific-credentials": out({ ServiceSpecificCredentials: u.service });
  case "list-ssh-public-keys": out({ SSHPublicKeys: u.ssh });
  case "list-signing-certificates": out({ Certificates: u.certs });
  case "update-access-key": setStatus("keys", "AccessKeyId", val("--access-key-id"));
  case "update-service-specific-credential": setStatus("service", "ServiceSpecificCredentialId", val("--service-specific-credential-id"));
  case "update-ssh-public-key": setStatus("ssh", "SSHPublicKeyId", val("--ssh-public-key-id"));
  case "update-signing-certificate": setStatus("certs", "CertificateId", val("--certificate-id"));
  case "delete-login-profile": if (!u.console) fail("NoSuchEntity"); u.console = false; out({});
  case "put-user-policy": u.policies = u.policies.filter((p) => p.name !== val("--policy-name")).concat({ name: val("--policy-name"), doc: val("--policy-document") }); out({});
}
fail("UnsupportedCommand " + cmd);
`;

test("AWS end to end: the relay finds every path, the removal closes them, the re-check confirms", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fake-aws-"));
  writeFileSync(join(dir, "aws"), fakeAws);
  chmodSync(join(dir, "aws"), 0o755);
  const state = join(dir, "state.json");
  const arn = "arn:aws:iam::123456789012:user/dev.one";
  writeFileSync(state, JSON.stringify({
    account: "123456789012",
    users: { "dev.one": {
      keys: [{ AccessKeyId: "AKIA00000000AAAA1111", Status: "Active" }], console: true,
      service: [{ ServiceSpecificCredentialId: "ACCA5555", ServiceName: "codecommit.amazonaws.com", Status: "Active" }],
      ssh: [{ SSHPublicKeyId: "APKA6666", Status: "Active" }], certs: [{ CertificateId: "CERT7777", Status: "Active" }], policies: [],
    } },
    roles: [{ RoleName: "PayrollAdmin", AssumeRolePolicyDocument: { Statement: [{ Effect: "Allow", Principal: { AWS: arn } }] } }],
  }));
  writeFileSync(join(dir, "hr.json"), JSON.stringify({ hrObserved: "2026-12-01T00:00:00Z", employees: [{ id: "E7", status: "terminated" }] }));
  writeFileSync(join(dir, "map.json"), JSON.stringify({ E7: "dev.one" }));
  const env = { ...process.env, PATH: dir + ":" + process.env.PATH, FAKE_AWS_STATE: state, AWS_ACCOUNT_ID: "123456789012" };
  const check = async () => {
    const r = await exec("node", ["relay/aws-access.mjs", join(dir, "hr.json"), join(dir, "map.json")], { env }).catch((e) => e);
    return JSON.parse(r.stdout).results[0];
  };

  const before = await check();
  assert.equal(before.decision, "ACCESS_RETAINED");
  assert.deepEqual(before.paths, ["Active access key …1111", "Console password", "Active service credential for codecommit.amazonaws.com",
    "Active SSH key …6666", "Active signing certificate …7777", "Can assume role PayrollAdmin"]);

  const run = async (args) => JSON.parse((await exec("aws", [...args, "--output", "json"], { env })).stdout || "{}");
  const detail = await executeRemoval({ action: "aws.disable_credentials", source: "aws:123456789012", account: before.account }, {}, { run });
  assert.match(detail, /deactivated access key …1111; removed console password; deactivated service credential …5555; deactivated SSH key …6666; deactivated signing certificate …7777; added the ComplyOSLeaverDenyAll policy/);

  const after = await check();
  assert.equal(after.decision, "NO_ACCESS", JSON.stringify(after));
  assert.ok(after.notes.some((n) => /maximum session duration/.test(n)));

  // Running the removal again changes nothing and still succeeds (idempotent retries).
  const again = await executeRemoval({ action: "aws.disable_credentials", source: "aws:123456789012", account: before.account }, {}, { run });
  assert.equal(again, "added the ComplyOSLeaverDenyAll policy");
  assert.equal(JSON.parse(readFileSync(state, "utf8")).users["dev.one"].policies.length, 1);
});
