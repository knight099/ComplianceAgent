// Plain-language wording for the presentation. All people, files and devices are fictional (Northstar Finance).
export const company = "Northstar Finance";

export const team = {
  analyst: { name: "Alex Morgan", role: "Security analyst" },
  officer: { name: "Priya Shah", role: "Security officer" },
};

export const leaver = {
  id: "EMP104",
  name: "Jordan Lee",
  job: "Payroll analyst, Finance",
  left: "14 November 2026",
};

export const checkText = {
  database: {
    title: "People who have left can no longer read payroll data",
    short: "Payroll access after leaving",
  },
  identity: {
    title: "People who have left lose their cloud, sign-in and code access",
    short: "Other access after leaving",
  },
  sharing: {
    title: "Files with personal data are not shared publicly",
    short: "Public file links",
  },
  laptops: {
    title: "Company laptops are encrypted",
    short: "Laptop encryption",
  },
};

export const systemText = {
  hr: ["HR directory (Workday)", "Who works here, and who has left"],
  pg: ["Payroll database (PostgreSQL)", "Who can open payroll tables. Salaries are not read."],
  entra: ["Microsoft Entra ID", "Sign-in accounts and group membership"],
  aws: ["AWS IAM and Identity Center", "Cloud access keys, sign-in and permission sets for each person"],
  github: ["GitHub", "Code repository membership"],
  iga: ["Saviynt", "Approved exceptions to the access rules"],
  files: ["Microsoft 365 (SharePoint and OneDrive)", "File sharing settings, and whether a file contains personal data"],
  devices: ["ComplyOS laptop collector", "Encryption status of each company laptop (Windows, macOS, Linux)"],
};

export const accessText = {
  pg: "Can open the payroll salary table",
  entra: "Member of the Finance group in Entra ID",
  aws: "Has the PayrollReader permission set in AWS",
  github: "Member of the Finance code repository",
};

const laptopOwners = { "LT-11": "Sam Patel, Sales", "LT-12": "Maria Gomez, Marketing" };

// Turns a raw finding from the audit engine into a sentence a non-specialist understands.
export function describe(item) {
  if (item.startsWith("EMP104")) {
    const system = item.split(" → ")[1];
    return {
      title: leaver.name + " left on " + leaver.left + " but still has access to " + system,
      owner: "Identity team",
      next: "Remove the access, then check again",
    };
  }
  if (item.startsWith("DOC-18"))
    return {
      title: "“Benefits contacts.xlsx” is shared with anyone who has the link",
      detail: "It contains staff email addresses and phone numbers. The values themselves are not copied into ComplyOS.",
      owner: "Microsoft 365 administrator",
      next: "Change the link to company-only",
    };
  const [id] = item.split(" · ");
  if (item.includes("encryption disabled"))
    return {
      title: "Laptop " + id + " (" + laptopOwners[id] + ") is not encrypted",
      owner: "IT endpoint team",
      next: "Turn on encryption",
    };
  if (item.includes("evidence missing"))
    return {
      title: "Laptop " + id + " (" + laptopOwners[id] + ") has not reported its encryption status",
      detail: "The audit will not guess. Someone needs to check this laptop.",
      owner: "IT endpoint team",
      next: "Get the laptop to check in, then re-run",
    };
  return { title: item, owner: "System owner", next: "Review" };
}

export const actorText = {
  Investigator: team.analyst.name + " (" + team.analyst.role + ")",
  "Security officer": team.officer.name + " (" + team.officer.role + ")",
  Executor: "ComplyOS (automatic)",
  Relay: "ComplyOS (automatic)",
  "Verification collector": "ComplyOS read-only check",
};

export const eventText = {
  "Propose scoped removal": "Requested removal of Jordan Lee's 4 remaining accesses",
  "Approve as security officer": "Approved the removal",
  "Execute approved removal": "Removed the approved access",
  "Retry PostgreSQL": "Retried the payroll database and removed the access",
  "Payroll connector unavailable. Other approved revocations completed.":
    "Removed 3 of 4 accesses. The payroll database did not respond.",
  "Read-only collector confirmed the approved grants were removed.":
    "Checked every system again. All 4 accesses are gone.",
  "Request removal of the public link": "Requested removal of the public link on “Benefits contacts.xlsx”",
  "Approve link removal": "Approved; the public link was removed",
  "Re-scan confirmed the file is no longer public": "Re-scanned the file: no longer shared publicly",
};

export function when(time) {
  return time
    ? new Date(time).toLocaleString(undefined, {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
}

// Tickets ComplyOS opens in the customer's ServiceNow or Jira for findings that are not fixed
// through ComplyOS itself; they update and close on their own when the finding is resolved.
export function ticketFor(item) {
  if (item.startsWith("DOC-18")) return { system: "ServiceNow", id: "INC0041207", team: "Microsoft 365 administrator" };
  if (item.includes("encryption disabled")) return { system: "Jira", id: "SEC-142", team: "IT endpoint team" };
  if (item.includes("evidence missing")) return { system: "Jira", id: "SEC-143", team: "IT endpoint team" };
  return null;
}

// What the laptop data scan found on the leaver's laptop (counts only; values never leave it).
export const laptopScan = {
  device: "LT-07",
  owner: "Jordan Lee",
  file: "Downloads/payroll_export_oct.csv",
  confirmed: [["Aadhaar numbers", 412], ["PAN numbers", 412]],
  toReview: [["phone-like numbers", 38]],
};

// Framework controls each check supports (suggested mapping; confirm with your auditor).
export const frameworkMap = [
  ["SOC 2", "CC6.2", "Removal of access when people leave", ["database", "identity"]],
  ["SOC 2", "CC6.7", "Restricting the movement of information", ["sharing", "laptops"]],
  ["ISO 27001:2022", "A.5.18", "Access rights", ["database", "identity"]],
  ["ISO 27001:2022", "A.8.24", "Use of cryptography", ["laptops"]],
  ["ISO 27001:2022", "A.5.14", "Information transfer", ["sharing"]],
  ["PCI DSS 4.0", "8.2.5", "Access for people who leave is revoked", ["identity", "database"]],
  ["DPDP Act 2023", "s.8(5)", "Reasonable security safeguards", ["sharing", "laptops", "database"]],
  ["DPDP Rules 2025", "Rule 6(1)(a)", "Encryption or masking of personal data", ["laptops"]],
  ["DPDP Rules 2025", "Rule 6(1)(b)", "Access control", ["database", "identity"]],
];
