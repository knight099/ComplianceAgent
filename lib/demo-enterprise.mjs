import { controls, draftPlan, sharingCheck } from "./demo-audit.mjs";

export const documents = [
  {
    name: "Employee Exit Procedure v3.2.md",
    text: [
      "# Employee exit procedure (v3.2, approved by the CISO on 1 July 2026)",
      "§1 HR records the leaving date within one working day.",
      "§2 On the last working day, remove the employee's read access to the payroll database.",
      "§3 Within 24 hours, disable the employee's Entra ID account, AWS IAM roles and GitHub organisation membership.",
      "§4 Before removing access, check Saviynt for any approved exception.",
    ].join("\n"),
  },
  {
    name: "Data Protection Policy 2026.md",
    text: [
      "# Data protection policy (2026 edition)",
      "§5.1 Files containing customer or employee personal data must never be shared through a public link.",
      "§5.2 All company laptops must have full-disk encryption turned on.",
      "§5.3 Staff complete privacy training every year.",
    ].join("\n"),
  },
];
export const sources = {
  hr: "HR directory",
  pg: "PostgreSQL",
  entra: "Entra ID",
  aws: "AWS IAM",
  github: "GitHub",
  iga: "Saviynt",
  files: "Microsoft 365",
  devices: "Intune",
};
const paths = ["pg", "entra", "aws", "github"];
const targets = {
  pg: "public.salaries · SELECT",
  entra: "Finance directory group",
  aws: "PayrollReader role",
  github: "Finance repository",
};
export const checks = {
  database: { title: controls.database.title, needs: ["hr", "pg"] },
  identity: {
    title: "Trace access to active entitlements and exceptions",
    needs: ["hr", "entra", "aws", "github", "iga"],
  },
  sharing: { title: controls.sharing.title, needs: ["files"] },
  laptops: { title: controls.laptops.title, needs: ["devices"] },
};
export function planFor(docs) {
  const plan = draftPlan(docs);
  const citations = docs.flatMap((d) =>
    d.text
      .split(/\r?\n/)
      .flatMap((quote, i) =>
        /entra|aws iam|github|saviynt/i.test(quote)
          ? [{ file: d.name, line: i + 1, quote }]
          : [],
      ),
  );
  if (citations.length) plan.push({ id: "identity", citations });
  return plan;
}
export function inventory() {
  return {
    people: Array.from({ length: 1000 }, (_, i) => ({
      id: "EMP" + (101 + i),
      terminated: i === 3,
    })),
    grants: paths.map((source) => ({
      source,
      employee: "EMP104",
      target: targets[source],
    })),
    exceptions: [],
    files: Array.from({ length: 500 }, (_, i) => ({
      id: "DOC-" + (i + 1),
      link: i === 17 ? "anyone" : "organization",
      content:
        i === 17
          ? "benefits@example.test · 202-555-0148"
          : "General staff guidance",
    })),
    devices: Array.from({ length: 800 }, (_, i) => ({
      id: "LT-" + (i + 1),
      encrypted: i === 10 ? false : i === 11 ? null : true,
    })),
  };
}
export function inspect(data, plan, scope) {
  return plan.map(({ id, citations }) => {
    const missing = checks[id].needs.filter((s) => !scope.includes(s));
    const result = {
      id,
      title: checks[id].title,
      citations: citations.map((c) => c.file + " L" + c.line),
      missing,
      findings: [],
      unknown: [],
      checked: 0,
    };
    if (missing.length) return result;
    if (id === "sharing") {
      result.checked = data.files.length;
      result.findings = sharingCheck(data.files);
    } else if (id === "laptops") {
      result.checked = data.devices.length;
      for (const device of data.devices) {
        if (device.encrypted === false)
          result.findings.push(device.id + " · encryption disabled");
        if (device.encrypted === null)
          result.unknown.push(device.id + " · encryption evidence missing");
      }
    } else {
      result.checked = data.people.length;
      const terminated = new Set(
        data.people.filter((p) => p.terminated).map((p) => p.id),
      );
      result.findings = data.grants
        .filter(
          (g) =>
            terminated.has(g.employee) &&
            (id === "database" ? g.source === "pg" : g.source !== "pg") &&
            !data.exceptions.some(
              (e) => e.source === g.source && e.employee === g.employee,
            ),
        )
        .map((g) => g.employee + " → " + sources[g.source] + " → " + g.target);
    }
    return result;
  });
}
