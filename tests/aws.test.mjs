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
