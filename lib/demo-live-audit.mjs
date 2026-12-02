// The presentation's six steps, run on a real laptop: policy → plan → scan → findings → fix → report.
// Pure functions over the live state; the API route holds the state and touches the file system.
import { auditFile, personById } from "./demo-laptop-policy.mjs";

export const team = {
  requester: { name: "Alex Kapoor", title: "Security Analyst" },
  approver: { name: "Priya Iyer", title: "Data owner" },
};

const EVIDENCE = {
  category: (r) => ["Laptop agent: kinds of data in each file", ...(r.roles.length ? ["Identity directory: the user's role"] : [])],
  access: () => ["Laptop agent: where each file came from", "Identity directory: which systems the user can open"],
  backup: () => ["Laptop agent: backup and archive copies"],
  duplicate: () => ["Laptop agent: identical copies of a file"],
};

/** One check per policy rule, with the evidence it needs. */
export function planChecks(policy) {
  return (policy?.rules ?? []).map((r, i) => ({
    id: "check-" + (i + 1),
    rule: r.id,
    title: r.text,
    categories: r.categories ?? [],
    roles: r.roles ?? [],
    quote: r.quote,
    file: r.file,
    line: r.line,
    evidence: EVIDENCE[r.kind]?.(r) ?? [],
  }));
}

const NEVER_SEVERE = (f) => f.reasons.some((r) => r.rule?.kind === "category" && !r.rule.roles?.length);

/** Files that break the policy or come from a system the user cannot open, most serious first. */
export function findingsOf(events, personId, policy) {
  const person = personById(personId);
  const files = (events ?? []).filter((e) => e.type === "file");
  return files
    .map((e) => ({ e, a: auditFile(e, person, policy) }))
    .filter(({ a }) => a.verdict === "violation" || a.verdict === "no-access")
    .map(({ e, a }) => {
      const f = { file: e.file, name: e.file.replace(/^folder-\d+\//, ""), kind: e.kind, categories: e.categories, environment: e.environment, duplicate: e.status === "duplicate", verdict: a.verdict, reasons: a.reasons, source: a.source, access: a.access };
      f.severity = a.verdict === "no-access" || NEVER_SEVERE(f) ? "critical" : "high";
      return f;
    })
    .sort((x, y) => (x.severity === y.severity ? 0 : x.severity === "critical" ? -1 : 1) || x.name.localeCompare(y.name));
}

export function notInspectedOf(events) {
  return (events ?? []).filter((e) => e.type === "file" && e.status === "not inspected").map((e) => ({ name: e.file.replace(/^folder-\d+\//, ""), reason: e.reason ?? "unreadable" }));
}

/** Where the story is, so each page can point to the next step. */
export function stepOf(s) {
  if (!s.policy) return "policies";
  if (!s.planApproved) return "plan";
  if (!s.baseline) return "audit";
  const fixes = Object.values(s.fixes ?? {});
  if (!fixes.length) return "findings";
  if (fixes.some((f) => !["verified", "accepted", "failed"].includes(f.status))) return "fix";
  return "report";
}

/** The audit report: what was checked, what was found, what was fixed and how it was proven. */
export function reportOf(s) {
  if (!s.baseline) return null;
  const { policy, person } = s.baseline;
  const findings = findingsOf(s.baseline.events, person, policy).map((f) => ({ ...f, fix: s.fixes?.[f.file] ?? null }));
  const status = (f) => (f.fix?.status === "verified" ? "fixed" : f.fix?.status === "accepted" ? "exception" : f.fix?.status === "failed" ? "fix failed" : f.fix ? "in progress" : "open");
  const checks = planChecks(policy).map((c) => {
    const hits = findings.filter((f) => f.reasons.some((r) => r.rule?.id === c.rule));
    return { ...c, failing: hits.length, open: hits.filter((f) => !["fixed", "exception"].includes(status(f))).length };
  });
  return {
    laptop: { device: s.baseline.device, user: personById(person) },
    folder: s.baseline.folder,
    policy: { name: policy.name, rules: policy.rules.length },
    plan: s.planApproved,
    scannedAt: s.baseline.at,
    verifiedAt: s.verifiedAt ?? null,
    stats: s.baseline.stats,
    checks,
    findings: findings.map((f) => ({ file: f.name, severity: f.severity, verdict: f.verdict, source: f.source, categories: f.categories, reasons: f.reasons.map((r) => ({ text: r.text, quote: r.rule?.quote, line: r.rule?.line })), status: status(f), fix: f.fix })),
    notInspected: notInspectedOf(s.baseline.events),
    history: s.history ?? [],
  };
}
