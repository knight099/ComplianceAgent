// Live laptop scan, presentation only: turns an uploaded data-handling policy into rules, and audits each
// scanned file against those rules and against the laptop user's access (a mock directory below).
// Pure functions: the server parses the policy, the dashboard audits files as the agent reports them.

const SECRETS = ["private key", "AWS access key", "GitHub token", "Slack token", "API key or password in code"];
export const ALL_CATEGORIES = [
  "Aadhaar number", "PAN", "GSTIN", "payment card number", "US SSN", "IBAN", "IFSC code", "date of birth", "address",
  "email address", "phone number", ...SECRETS,
];

// Words in a policy sentence → the scanner's data categories.
const CATEGORY_WORDS = [
  [/\baadhaa?r\b/i, ["Aadhaar number"]],
  [/\bpan\b|permanent account number/i, ["PAN"]],
  [/government[- ]issued id|identity numbers?|national id/i, ["Aadhaar number", "PAN", "US SSN"]],
  [/\bgstin\b|\bgst number/i, ["GSTIN"]],
  [/(payment|credit|debit) cards?( numbers?)?|card numbers?/i, ["payment card number"]],
  [/social security/i, ["US SSN"]],
  [/\biban\b/i, ["IBAN"]],
  [/\bifsc\b|bank account/i, ["IFSC code", "IBAN"]],
  [/dates? of birth|\bdob\b|birth ?dates?/i, ["date of birth"]],
  [/(home|residential|postal) address(es)?/i, ["address"]],
  [/e-?mail address(es)?|contact details/i, ["email address"]],
  [/phone numbers?|mobile numbers?|contact details/i, ["phone number"]],
  [/api keys?|passwords?|tokens?|private keys?|secrets?|credentials?/i, SECRETS],
];
const ROLES = ["HR", "Payroll", "Finance", "Sales", "Support", "Engineering", "Security", "Legal"];
const NEVER = /\b(never|must not|may not|not permitted|prohibited|forbidden|not allowed)\b/i;
const ONLY = /\bonly\b/i;

/** Rules from a policy's text. Each rule quotes the line it comes from. */
export function parsePolicy(name, text) {
  const rules = [];
  const unmatched = [];
  // PDFs and Word files wrap long sentences: join a line that has not ended into the next one,
  // unless the next one starts a new numbered or bulleted item.
  const logical = [];
  String(text ?? "").split(/\r?\n/).forEach((raw, index) => {
    const clean = raw.replace(/\s+\.$/, "").trim();
    const last = logical.at(-1);
    if (clean && last && last.open && !/^(\d+[.)]|[-*•#>])\s/.test(clean)) {
      last.text += " " + clean;
    } else if (clean) {
      logical.push({ text: clean, line: index + 1 });
    }
    if (logical.length) logical.at(-1).open = Boolean(clean) && !/[.!?:;]$/.test(logical.at(-1).text) && logical.at(-1).text.length > 40;
  });
  logical.forEach(({ text: raw, line: lineNo }) => {
    const line = raw.replace(/^[\s>*#\-•\d.)]+/, "").trim();
    if (!line) return;
    const cite = { file: name, line: lineNo, quote: line };
    const categories = [...new Set(CATEGORY_WORDS.flatMap(([rx, cats]) => (rx.test(line) ? cats : [])))];
    const roles = ROLES.filter((r) => new RegExp("\\b" + r + "\\b", "i").test(line));
    const never = NEVER.test(line);
    if (/\bbackups?\b|old copies|archived? copies/i.test(line) && never) {
      rules.push({ id: "no-backups", kind: "backup", text: "No backups of personal data on laptops", ...cite });
    } else if (/duplicate|one copy|single copy/i.test(line)) {
      rules.push({ id: "no-duplicates", kind: "duplicate", text: "Keep one copy; delete duplicates", ...cite });
    } else if (/(systems?|folders?|shares?|sources?)\b.*\b(access|granted|permission)/i.test(line) && !categories.length) {
      rules.push({ id: "access", kind: "access", text: "Only files from systems the person can access", ...cite });
    } else if (categories.length && never && !roles.length) {
      rules.push({ id: "never-" + rules.length, kind: "category", categories, roles: [], text: "Never on a laptop", ...cite });
    } else if (categories.length && roles.length && (ONLY.test(line) || /\bmay\b|\bpermitted\b/i.test(line))) {
      rules.push({ id: "roles-" + rules.length, kind: "category", categories, roles, text: "Only " + roles.join(", ") + " staff", ...cite });
    } else if (!/^(version|effective|owner|approved|title)\b/i.test(line) && line.length > 25) {
      unmatched.push(cite);
    }
  });
  const covered = [...new Set(rules.flatMap((r) => r.categories ?? []))];
  return { name, rules, unmatched: unmatched.slice(0, 20), notCovered: ALL_CATEGORIES.filter((c) => !covered.includes(c)) };
}

// ---------- mock directory: who uses the laptop, and which systems they can open ----------
export const systems = {
  hr: { name: "HR file share", groups: ["HR"] },
  payroll: { name: "Payroll system", groups: ["Payroll"] },
  finance: { name: "Finance share", groups: ["Finance"] },
  crm: { name: "Salesforce CRM", groups: ["Sales"] },
  support: { name: "Support desk", groups: ["Support", "Sales"] },
  github: { name: "GitHub and secrets vault", groups: ["Engineering"] },
  secmail: { name: "Security team mailbox", groups: ["Security"] },
  shared: { name: "Company shared drive", groups: ["Everyone"] },
};

export const people = [
  { id: "sam", name: "Sam Mehta", title: "Sales Manager", roles: ["Sales"] },
  { id: "priya", name: "Priya Iyer", title: "HR Business Partner", roles: ["HR", "Payroll"] },
  { id: "meera", name: "Meera Das", title: "Finance Controller", roles: ["Finance", "Payroll"] },
  { id: "dev", name: "Dev Nair", title: "Backend Engineer", roles: ["Engineering"] },
  { id: "alex", name: "Alex Kapoor", title: "Security Analyst", roles: ["Security"] },
];

export const personById = (id) => people.find((p) => p.id === id) ?? people[0];
export const canOpen = (person, systemId) =>
  systems[systemId].groups.some((g) => g === "Everyone" || person.roles.includes(g));

// Where each file in demo_folder came from (longest matching path first); other folders fall back to "not mapped".
const SOURCES = [
  ["HR/Payroll/", "payroll"], ["HR/", "hr"], ["Downloads/employee_master", "hr"], ["Backups/employee_master", "hr"],
  ["Finance/Payments/neft", "payroll"], ["Finance/", "finance"], ["Sales/", "crm"], ["Support/", "support"],
  ["Engineering/", "github"], ["Mail/", "secmail"], ["Shared/", "shared"], ["Operations/", "shared"],
  ["Notes/", "shared"], ["Policies/", "shared"], ["Misc/", "shared"],
];

export function sourceOf(file) {
  const path = String(file).replace(/^folder-\d+\//, "");
  const hit = SOURCES.find(([prefix]) => path.startsWith(prefix));
  return hit ? hit[1] : null;
}

/**
 * Audits one scanned file. Returns { verdict, reasons } where verdict is "violation", "no-access",
 * "allowed", "clean" or "not inspected", and each reason names the rule and quotes the policy.
 */
export function auditFile(event, person, policy) {
  if (event.status === "not inspected") return { verdict: "not inspected", reasons: [] };
  const cats = Object.keys(event.categories ?? {});
  const reasons = [];
  const rules = policy?.rules ?? [];
  const source = sourceOf(event.file);
  const accessRule = rules.find((r) => r.kind === "access");
  if (cats.length && accessRule && source && !canOpen(person, source))
    reasons.push({ kind: "no-access", text: `${person.name} has no access to ${systems[source].name}, yet the file is on their laptop`, rule: accessRule });
  for (const rule of rules.filter((r) => r.kind === "category")) {
    const hit = rule.categories.filter((c) => cats.includes(c));
    if (!hit.length) continue;
    if (!rule.roles.length) reasons.push({ kind: "policy", text: hit.join(", ") + ": never allowed on a laptop", rule });
    else if (!rule.roles.some((r) => person.roles.includes(r)))
      reasons.push({ kind: "policy", text: hit.join(", ") + ": only " + rule.roles.join(", ") + " staff may hold this", rule });
  }
  const backup = rules.find((r) => r.kind === "backup");
  if (cats.length && backup && event.environment === "backup") reasons.push({ kind: "policy", text: "Backup copy of personal data", rule: backup });
  const dup = rules.find((r) => r.kind === "duplicate");
  if (cats.length && dup && event.status === "duplicate") reasons.push({ kind: "policy", text: "Duplicate copy of personal data", rule: dup });
  const verdict = reasons.some((r) => r.kind === "no-access") ? "no-access" : reasons.length ? "violation" : cats.length ? "allowed" : "clean";
  return { verdict, reasons, source: source ? systems[source].name : null, access: source ? canOpen(person, source) : null };
}
