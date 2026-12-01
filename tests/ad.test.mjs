import test from "node:test";
import assert from "node:assert/strict";
import { auditAdLeavers, disableAdAccount, escapeFilter, expired } from "../connectors/ad/index.mjs";
import { executeRemoval } from "../connectors/remove-access.mjs";
import { validateLeaverReport } from "../lib/leaver-access-contract.mjs";

const BASE = "DC=corp,DC=example,DC=com";
const dn = (cn, ou = "Users") => `CN=${cn},OU=${ou},${BASE}`;
// 2020-01-01 as AD FILETIME (100 ns since 1601).
const past = String((BigInt(Date.parse("2020-01-01")) + 11644473600000n) * 10000n);

// Simulated AD: users, nested groups (member chain), userAccountControl writes.
function directory() {
  const users = [
    { dn: dn("Asha Rao"), distinguishedName: dn("Asha Rao"), sAMAccountName: "asha", userAccountControl: "512", accountExpires: "0", employeeID: "E1" },
    { dn: dn("Ravi K"), distinguishedName: dn("Ravi K"), sAMAccountName: "ravi", userAccountControl: "514", accountExpires: "0", employeeID: "E2" },
    { dn: dn("Meera (Contractor\\, Ops)"), distinguishedName: dn("Meera (Contractor\\, Ops)"), sAMAccountName: "meera", userAccountControl: "512", accountExpires: past, employeeID: "E3" },
    { dn: dn("Dev"), distinguishedName: dn("Dev"), sAMAccountName: "dev", userAccountControl: "512", accountExpires: "9223372036854775807", employeeID: "E5" },
  ];
  const groups = [
    { dn: dn("Payroll Readers", "Groups"), cn: "Payroll Readers", member: [dn("Asha Rao")] },
    { dn: dn("Finance", "Groups"), cn: "Finance", member: [dn("Payroll Readers", "Groups")] },
    { dn: dn("Domain Admins", "Groups"), cn: "Domain Admins", member: [dn("Finance", "Groups")] },
  ];
  const chain = (target) => {
    const out = new Set();
    const walk = (d) => { for (const g of groups) if (g.member.includes(d) && !out.has(g)) { out.add(g); walk(g.dn); } };
    walk(target);
    return [...out];
  };
  const writes = [];
  return {
    writes, users,
    async search(base, { filter }) {
      assert.equal(base, BASE);
      let m;
      if ((m = /^\(&\(objectClass=group\)\(member:1\.2\.840\.113556\.1\.4\.1941:=(.+)\)\)$/.exec(filter))) {
        const target = m[1].replace(/\\([0-9a-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
        return chain(target).map((g) => ({ dn: g.dn, cn: g.cn }));
      }
      if ((m = /\(sAMAccountName=(.+)\)\)$/.exec(filter))) return users.filter((u) => u.sAMAccountName === m[1]);
      if (filter.includes("(employeeID=*)")) return users.map((u) => ({ ...u }));
      throw Error("unexpected filter " + filter);
    },
    async modify(target, attribute, value) {
      writes.push([target, attribute, value]);
      users.find((u) => u.distinguishedName === target).userAccountControl = value;
    },
  };
}

const scope = { hrObserved: new Date().toISOString(), employees: [["E1", "terminated"], ["E2", "terminated"], ["E3", "terminated"], ["E4", "terminated"], ["E5", "active"]].map(([id, status]) => ({ id, status })) };

test("AD: enabled leavers with nested and privileged groups; disable; re-check", async () => {
  const d = directory();
  const report = validateLeaverReport(await auditAdLeavers(scope, { source: "ad:corp.example.com", baseDn: BASE }, d));
  const by = Object.fromEntries(report.results.map((r) => [r.employeeId, r]));
  assert.deepEqual(by.E1.paths, ["Account is enabled and can sign in to the domain", "Privileged group Domain Admins", "Group Finance", "Group Payroll Readers"]);
  assert.deepEqual([by.E2.decision, by.E2.notes], ["NO_ACCESS", ["Account is disabled"]]);
  assert.deepEqual([by.E3.decision, by.E3.notes], ["NO_ACCESS", ["Account has expired"]]);
  assert.equal(by.E4.decision, "UNKNOWN");
  assert.ok(!by.E5);

  const detail = await executeRemoval({ action: "ad.disable_account", account: "asha" }, { directory: d, baseDn: BASE });
  assert.match(detail, /^disabled the account/);
  assert.deepEqual(d.writes, [[dn("Asha Rao"), "userAccountControl", "514"]], "only the disable bit is set; nothing is moved or deleted");
  assert.equal(await disableAdAccount("asha", { baseDn: BASE }, d), "account was already disabled");
  assert.equal(await disableAdAccount("nobody", { baseDn: BASE }, d), "account no longer exists");
  await assert.rejects(disableAdAccount("x*)(uid=*", { baseDn: BASE }, d), /Invalid/);
  const again = await auditAdLeavers(scope, { source: "ad:corp.example.com", baseDn: BASE }, d);
  assert.equal(again.results.find((r) => r.employeeId === "E1").decision, "NO_ACCESS");
});

test("AD: unreadable directory is unknown; filters are escaped; expiry is read correctly", async () => {
  const r = await auditAdLeavers(scope, { source: "ad:corp", baseDn: BASE }, { search: async () => { throw Error("LDAP 49 invalid credentials"); } });
  assert.ok(r.results.every((x) => x.decision === "UNKNOWN"));
  assert.equal(escapeFilter("CN=a*(b)\\c"), "CN=a\\2a\\28b\\29\\5cc");
  assert.equal(expired(past), true);
  assert.equal(expired("0"), false);
  assert.equal(expired("9223372036854775807"), false);
  await assert.rejects(auditAdLeavers(scope, { source: "ad:corp", baseDn: "not a dn" }, {}), /AD_BASE_DN/);
});
