// On-premises Active Directory over LDAPS: leavers whose accounts are still enabled, their group
// memberships (nested, through LDAP_MATCHING_RULE_IN_CHAIN), and disabling accounts.
//
// directory: { search(base, { filter, attributes, scope }) -> entries, modify(dn, attribute, value) }
// (connect.mjs builds it with ldapts on an ldaps:// or StartTLS connection). Accounts are matched by
// the HR employee ID in employeeID (AD_EMPLOYEE_ATTRIBUTE to change it). Passwords and hashes are
// never requested.
import { format, summarize } from "../../lib/leaver-access-contract.mjs";

const DISABLED = 0x2;
const PRIVILEGED = /^(Domain Admins|Enterprise Admins|Schema Admins|Administrators|Account Operators|Backup Operators|Server Operators|Print Operators|DnsAdmins|Group Policy Creator Owners)$/i;
const IN_CHAIN = "1.2.840.113556.1.4.1941";

// RFC 4515 escaping for values placed in filters.
export const escapeFilter = (v) => String(v).replace(/[\\*()\0]/g, (c) => "\\" + c.charCodeAt(0).toString(16).padStart(2, "0"));
const one = (v) => (Array.isArray(v) ? v[0] : v);
const cn = (dn) => /^CN=((?:\\,|[^,])+)/i.exec(dn)?.[1]?.replace(/\\,/g, ",") ?? dn;

// accountExpires: 100-ns intervals since 1601; 0 or 0x7FFFFFFFFFFFFFFF means never.
export function expired(accountExpires, now = Date.now()) {
  const v = BigInt(String(one(accountExpires) ?? "0") || "0");
  if (v === 0n || v === 9223372036854775807n) return false;
  return Number(v / 10000n) - 11644473600000 < now;
}

export async function auditAdLeavers(scope, { source, baseDn, attribute = "employeeID" }, directory) {
  if (typeof source !== "string" || !/^ad:[\w.-]{1,190}$/.test(source)) throw Error("Set AD_SOURCE to ad:<domain>, for example ad:corp.example.com");
  if (typeof baseDn !== "string" || !/^(?:(?:DC|OU|CN)=[^,]+,?)+$/i.test(baseDn)) throw Error("Set AD_BASE_DN, for example DC=corp,DC=example,DC=com");
  if (!/^[A-Za-z][\w-]{0,63}$/.test(attribute)) throw Error("Invalid AD attribute");
  const coverage = { accounts: false, groups: false };
  const errors = [];
  const byEmployee = new Map();
  try {
    const entries = await directory.search(baseDn, {
      scope: "sub", filter: `(&(objectCategory=person)(objectClass=user)(${attribute}=*))`,
      attributes: ["distinguishedName", "sAMAccountName", "userAccountControl", "accountExpires", attribute],
    });
    for (const e of entries) {
      const id = one(e[attribute]);
      if (!id) continue;
      byEmployee.set(String(id), [...(byEmployee.get(String(id)) ?? []), e]);
    }
    coverage.accounts = true;
  } catch (e) {
    errors.push("accounts: " + String(e.message).slice(0, 200));
  }
  let groupsOk = true;
  const results = [];
  for (const employee of scope.employees.filter((x) => x.status === "terminated")) {
    const base = { employeeId: employee.id };
    if (!coverage.accounts) {
      results.push({ ...base, decision: "UNKNOWN", reason: "Active Directory accounts could not be read" });
      continue;
    }
    const found = byEmployee.get(employee.id) ?? [];
    if (!found.length) {
      results.push({ ...base, decision: "UNKNOWN", reason: `No AD account carries this employee ID in ${attribute}` });
      continue;
    }
    for (const e of found) {
      const account = String(one(e.sAMAccountName) ?? e.dn);
      const uac = Number(one(e.userAccountControl) ?? 0);
      if (uac & DISABLED) {
        results.push({ ...base, account, decision: "NO_ACCESS", notes: ["Account is disabled"] });
        continue;
      }
      if (expired(e.accountExpires)) {
        results.push({ ...base, account, decision: "NO_ACCESS", notes: ["Account has expired"] });
        continue;
      }
      const paths = ["Account is enabled and can sign in to the domain"];
      try {
        const dn = String(one(e.distinguishedName) ?? e.dn);
        const groups = await directory.search(baseDn, { scope: "sub", filter: `(&(objectClass=group)(member:${IN_CHAIN}:=${escapeFilter(dn)}))`, attributes: ["cn"] });
        const names = groups.map((g) => String(one(g.cn) ?? cn(g.dn))).sort();
        for (const n of names.filter((x) => PRIVILEGED.test(x))) paths.push("Privileged group " + n);
        for (const n of names.filter((x) => !PRIVILEGED.test(x))) paths.push("Group " + n);
      } catch (err) {
        groupsOk = false;
        errors.push("groups for one account: " + String(err.message).slice(0, 160));
      }
      results.push({ ...base, account, decision: "ACCESS_RETAINED", paths: paths.slice(0, 200) });
    }
  }
  coverage.groups = coverage.accounts && groupsOk;
  return {
    format, system: "ad", source, hrObserved: scope.hrObserved ?? null, observedAt: new Date().toISOString(),
    coverage, errors: errors.slice(0, 50), summary: summarize(results), results,
  };
}

// Executor: set ACCOUNTDISABLE in userAccountControl. Nothing is deleted or moved; group
// memberships stay so the account can be re-enabled. Kerberos tickets issued earlier stay valid
// until they expire (10 hours by default); sessions on member servers are not ended.
export async function disableAdAccount(account, { baseDn }, directory) {
  if (typeof account !== "string" || !/^[^\0"/\\[\]:;|=,+*?<>]{1,104}$/.test(account)) throw Error("Invalid sAMAccountName");
  const found = await directory.search(baseDn, { scope: "sub", filter: `(&(objectCategory=person)(objectClass=user)(sAMAccountName=${escapeFilter(account)}))`, attributes: ["distinguishedName", "userAccountControl"] });
  if (!found.length) return "account no longer exists";
  if (found.length > 1) throw Error("More than one account has this name");
  const uac = Number(one(found[0].userAccountControl) ?? 0);
  if (uac & DISABLED) return "account was already disabled";
  await directory.modify(String(one(found[0].distinguishedName) ?? found[0].dn), "userAccountControl", String(uac | DISABLED));
  return "disabled the account (Kerberos tickets already issued expire on their own)";
}
