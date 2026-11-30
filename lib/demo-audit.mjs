export const controls = {
  database: {title: "Review payroll access after termination", source: "PostgreSQL and HR", request: "Database owner · read-only grant metadata and employee status", pattern: /postgres|database|payroll|offboarding/i},
  sharing: {title: "Find personal data behind public sharing links", source: "Microsoft 365", request: "Microsoft 365 administrator · approved SharePoint files and sharing permissions", pattern: /sharepoint|onedrive|microsoft 365|shar(e|ing).*file|public link/i},
  laptops: {title: "Check encryption on issued laptops", source: "IT laptop inventory", request: "IT administrator · managed-device inventory and encryption status", pattern: /laptop|intune|device encryption/i}
};

export const samples = [
  {name:"Offboarding SOP.md", text:"§1 On termination, remove employee read access to the payroll database."},
  {name:"Privacy control extract.txt", text:"§2 Check SharePoint files for personal data exposed by public links.\n§3 Require disk encryption on all issued laptops."}
];

export function draftPlan(documents) {
  const lines = documents.flatMap(doc => doc.text.split(/\r?\n/).flatMap((line, i) =>
    line.trim() ? [{file:doc.name, line:i + 1, quote:line.trim()}] : []));
  return Object.entries(controls).flatMap(([id, control]) => {
    const citations = lines.filter(item => control.pattern.test(item.quote));
    return citations.length ? [{id, citations}] : [];
  });
}

export function sharingCheck(files) {
  const findings = [];
  for (const file of files) {
    const categories = [];
    if (/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/i.test(file.content)) categories.push("email address");
    if (/\b\d{3}-\d{3}-\d{4}\b/.test(file.content)) categories.push("phone number");
    if (file.link === "anyone" && categories.length) findings.push(file.id + " · public link · " + categories.join(", "));
  }
  return findings;
}

export function laptopCheck(devices) {
  return devices.map(d => d.id + " · " + (d.encrypted === true ? "encrypted" : d.encrypted === false ? "encryption disabled" : "unknown · evidence missing"));
}

export async function databaseCheck() {
  async function read(url) {
    const r = await fetch(url, {cache:"no-store"});
    if (!r.ok) throw Error();
    return r.json();
  }
  const base = "/api/v1/access-reviews";
  const latest = (await read(base)).find(r => r.source === "payroll" && r.policy_id === "offboarding");
  if (!latest) throw Error();
  const report = await read(base + "?id=" + encodeURIComponent(latest.id));
  const rows = report.rows.filter(r => r.employeeId === "EMP104" && r.resource.join(".") === "public.salaries");
  if (!rows.length) throw Error();
  return rows.map(r => r.employeeId + " · public.salaries · " + r.outcome + " · observed " + report.observedAt);
}
