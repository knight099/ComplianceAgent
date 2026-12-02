// Framework mapping: which controls each ComplyOS check and safeguard supports, and whether the
// current evidence supports each control. Built-in mappings are ComplyOS suggestions to review
// with your auditor; organizations can add their own frameworks (for example RBI directions).
import { scopedQuery } from "./store.mjs";
import { auditStatus } from "./audit-workflow.mjs";
import { verifyVault } from "./evidence-vault.mjs";
import { classificationOverview } from "./data-classification.mjs";
import { coverage as coverageOf } from "./coverage.mjs";
import { listBreaches } from "./breaches.mjs";
import { latestLeaverReports } from "./leaver-access.mjs";

// Evidence signals a control can rely on.
export const signals = {
  "check:database": "Leavers and transfers lose access to sensitive database tables (audit check)",
  "check:identity": "Leavers lose directory, cloud and code access (audit check)",
  "check:sharing": "Files with personal data are not shared publicly (audit check)",
  "check:laptops": "Company laptops are encrypted (audit check)",
  "check:classification": "Sensitive data is located and every sensitive table has an access review",
  "platform:two_person_approval": "Every access removal needs a second person's approval",
  "platform:independent_verification": "Removals are confirmed by an independent read-only re-check",
  "platform:evidence_vault": "Evidence and decisions are kept in a tamper-evident, signed vault",
  "platform:retention": "Evidence retention periods and legal holds are configured",
  "platform:activity_logging": "Administrative, AI and access actions are logged per organization",
  "check:protection": "Sensitive data is encrypted, masked or access-restricted where it is stored",
  "check:monitoring": "Every known system and laptop reports evidence regularly (coverage)",
  "platform:log_retention": "Logs and evidence are kept for at least one year",
  "platform:breach_register": "Breaches are recorded and the Board's 72-hour report is tracked",
  "attest:backups": "Backups and continued processing after a compromise (evidence supplied by the organization)",
};

const c = (id, title, mapped) => ({ id, title, signals: mapped });
export const builtIn = [
  {
    id: "soc2", name: "SOC 2 Trust Services Criteria", version: "2017 (revised points of focus 2022)", builtIn: true,
    controls: [
      c("CC6.1", "Logical access security over protected information assets", ["check:database", "check:identity", "check:laptops"]),
      c("CC6.2", "User registration, authorization and removal of credentials", ["check:identity", "check:database", "platform:two_person_approval"]),
      c("CC6.3", "Role-based access, least privilege and segregation of duties", ["check:database", "platform:two_person_approval"]),
      c("CC6.7", "Restriction of transmission and movement of information", ["check:sharing", "check:laptops"]),
      c("CC7.2", "Monitoring of system components for anomalies", ["platform:activity_logging", "platform:evidence_vault"]),
      c("CC8.1", "Authorized, tested and approved changes", ["platform:two_person_approval", "platform:independent_verification"]),
    ],
  },
  {
    id: "iso27001", name: "ISO/IEC 27001 Annex A", version: "2022", builtIn: true,
    controls: [
      c("A.5.9", "Inventory of information and other associated assets", ["check:classification"]),
      c("A.5.12", "Classification of information", ["check:classification"]),
      c("A.5.15", "Access control", ["check:database", "check:identity"]),
      c("A.5.18", "Access rights", ["check:database", "check:identity", "platform:two_person_approval", "platform:independent_verification"]),
      c("A.6.5", "Responsibilities after termination or change of employment", ["check:identity", "check:database"]),
      c("A.5.14", "Information transfer", ["check:sharing"]),
      c("A.8.12", "Data leakage prevention", ["check:sharing"]),
      c("A.8.1", "User endpoint devices", ["check:laptops"]),
      c("A.8.24", "Use of cryptography", ["check:laptops"]),
      c("A.8.15", "Logging", ["platform:activity_logging", "platform:evidence_vault"]),
      c("A.5.33", "Protection of records", ["platform:evidence_vault", "platform:retention"]),
      c("A.5.28", "Collection of evidence", ["platform:evidence_vault"]),
    ],
  },
  {
    id: "pci-dss", name: "PCI DSS", version: "4.0", builtIn: true,
    controls: [
      c("7.2.1", "Access control model defined and least privilege applied", ["check:database"]),
      c("7.2.4", "User accounts and access privileges reviewed periodically", ["check:database", "check:identity"]),
      c("8.2.5", "Access for terminated users is immediately revoked", ["check:identity", "check:database", "platform:independent_verification"]),
      c("10.2.1", "Audit logs are enabled and active", ["platform:activity_logging"]),
      c("10.3.2", "Audit log files are protected from modification", ["platform:evidence_vault"]),
      c("10.5.1", "Audit log history is retained", ["platform:retention", "platform:evidence_vault"]),
    ],
  },
  {
    id: "dpdp", name: "Digital Personal Data Protection Act (India) and DPDP Rules", version: "Act 2023, Rules 2025", builtIn: true,
    note: "Rule references follow the DPDP Rules notified in November 2025. Confirm the legal mapping with counsel before relying on it.",
    controls: [
      c("s.8(4)", "Appropriate technical and organisational measures", ["check:database", "check:identity", "platform:two_person_approval"]),
      c("s.8(5)", "Reasonable security safeguards to prevent a personal data breach", ["check:sharing", "check:laptops", "check:database"]),
      c("s.8(6)", "Intimate the Board and each affected Data Principal of a breach", ["platform:breach_register"]),
      c("s.8(7)", "Erasure when the purpose is no longer served (as applicable)", ["platform:retention"]),
      c("Rule 6(1)(a)", "Encryption, obfuscation, masking or virtual tokens for personal data", ["check:protection", "check:laptops"]),
      c("Rule 6(1)(b)", "Access control over computer resources used for processing", ["check:database", "check:identity", "platform:two_person_approval"]),
      c("Rule 6(1)(c)", "Visibility of access through logs, monitoring and review to detect unauthorised access", ["check:monitoring", "platform:activity_logging", "platform:evidence_vault"]),
      c("Rule 6(1)(d)", "Continued processing if confidentiality, integrity or availability is compromised, including backups", ["attest:backups"]),
      c("Rule 6(1)(e)", "Retain logs and personal data for one year to detect and investigate unauthorised access", ["platform:log_retention"]),
      c("Rule 7", "Breach intimation: Data Principals without delay; the Board without delay and a detailed report within 72 hours", ["platform:breach_register"]),
    ],
  },
];

export function validateFramework(f) {
  const fail = (m) => { throw Error("Invalid framework: " + m); };
  if (!f || typeof f !== "object") fail("not an object");
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(f.id ?? "")) fail("id must be lowercase letters, digits and dashes");
  if (builtIn.some((b) => b.id === f.id)) fail("id is used by a built-in framework");
  if (typeof f.name !== "string" || !f.name.trim() || f.name.length > 200) fail("name");
  if (typeof f.version !== "string" || f.version.length > 60) fail("version");
  if (!Array.isArray(f.controls) || !f.controls.length || f.controls.length > 500) fail("controls");
  for (const ctl of f.controls) {
    if (typeof ctl.id !== "string" || !ctl.id || ctl.id.length > 60) fail("control id");
    if (typeof ctl.title !== "string" || !ctl.title || ctl.title.length > 300) fail("control title for " + ctl.id);
    if (!Array.isArray(ctl.signals) || !ctl.signals.length || !ctl.signals.every((s) => Object.hasOwn(signals, s)))
      fail("control " + ctl.id + " must list signals from: " + Object.keys(signals).join(", "));
  }
  return { id: f.id, name: f.name.trim(), version: f.version, controls: f.controls.map(({ id, title, signals: s }) => ({ id, title, signals: s })) };
}

// Status of every signal from the organization's current data.
export async function signalStatus(org) {
  const q = (sql) => scopedQuery("assessment", org, sql, [org]).then((r) => r.rows[0]);
  const [audit, vault, removals, retention, activity, classes, cov, breaches, leaver, shortest] = await Promise.all([
    auditStatus(org), verifyVault(org),
    q("SELECT count(*) FILTER (WHERE approver IS NOT NULL)::int AS approved, count(*) FILTER (WHERE state='verified')::int AS verified FROM access_removals WHERE organization_id=$1"),
    q("SELECT count(*)::int AS n FROM retention_policies WHERE organization_id=$1"),
    q("SELECT (SELECT count(*) FROM admin_events WHERE organization_id=$1)::int + (SELECT count(*) FROM ai_activity WHERE organization_id=$1)::int AS n"),
    classificationOverview(org),
    coverageOf(org), listBreaches(org), latestLeaverReports(org),
    q("SELECT min(days)::int AS days, count(*)::int AS n FROM retention_policies WHERE organization_id=$1"),
  ]);
  const out = {};
  for (const id of ["database", "identity", "sharing", "laptops"]) {
    const f = audit.findings.find((x) => x.id === id);
    out["check:" + id] = !f
      ? { status: "not assessed", detail: "Not in the approved audit plan" }
      : f.open > 0 ? { status: "gap", detail: f.detail }
      : !f.ready ? { status: "not assessed", detail: "Waiting for evidence" }
      : { status: "supported", detail: f.unknown ? f.unknown + " results unknown" : "No open findings" };
  }
  const unreviewed = classes.flatMap((c) => c.unreviewedSensitive);
  const fresh = classes.some((c) => Date.now() - Date.parse(c.observedAt) < 90 * 86400000);
  out["check:classification"] = !classes.length || !fresh
    ? { status: "not assessed", detail: classes.length ? "Last classification is older than 90 days" : "No data classification yet" }
    : unreviewed.length ? { status: "gap", detail: unreviewed.length + " sensitive tables without an access review" }
    : { status: "supported", detail: classes.reduce((n, c) => n + c.entries.length, 0) + " sensitive locations classified, all reviewed" };
  out["platform:two_person_approval"] = { status: "supported", detail: `Enforced for every removal; ${removals.approved} approvals recorded` };
  out["platform:independent_verification"] = removals.verified
    ? { status: "supported", detail: `${removals.verified} removals verified by a fresh check` }
    : { status: "not assessed", detail: "No removal has been verified yet" };
  out["platform:evidence_vault"] = !vault.valid
    ? { status: "gap", detail: "Vault verification failed" }
    : vault.checkpoints.length ? { status: "supported", detail: `${vault.entries} entries, sealed` }
    : { status: "not assessed", detail: "Vault intact but not sealed yet" };
  out["platform:retention"] = retention.n ? { status: "supported", detail: `${retention.n} retention periods set` } : { status: "not assessed", detail: "No retention periods set" };
  out["platform:activity_logging"] = { status: "supported", detail: `${activity.n} logged administrative and AI actions` };

  // Protection: sensitive production tables readable in clear, S3 buckets without default encryption, unencrypted laptops.
  const exposed = classes.flatMap((c) => c.entries.filter((e) => e.environment === "production" && e.protection?.unprotectedColumns?.length).map((e) => c.source + " " + e.location));
  const plainBuckets = leaver.filter((r) => r.system === "aws").flatMap((r) => (r.report.storage ?? []).filter((b) => b.encryption === "none").map((b) => b.bucket));
  const laptops = audit.findings.find((x) => x.id === "laptops");
  const protectionGaps = [
    exposed.length && `${exposed.length} sensitive tables with columns in clear (${exposed.slice(0, 3).join(", ")}${exposed.length > 3 ? "…" : ""})`,
    plainBuckets.length && `${plainBuckets.length} S3 buckets without default encryption`,
    laptops?.open && `${laptops.open} unencrypted laptops`,
  ].filter(Boolean);
  const assessed = classes.some((c) => c.entries.some((e) => e.protection)) || leaver.some((r) => r.report.storage) || laptops?.ready;
  out["check:protection"] = protectionGaps.length ? { status: "gap", detail: protectionGaps.join("; ") }
    : assessed ? { status: "supported", detail: "Sensitive tables, S3 buckets and laptops checked; none in clear" }
    : { status: "not assessed", detail: "No protection evidence yet (classify a database, run the AWS check with --s3, or collect laptop encryption)" };
  out["check:monitoring"] = !cov.estimated ? { status: "not assessed", detail: "No systems known yet" }
    : cov.covered < cov.estimated ? { status: "gap", detail: cov.headline + "; not reporting: " + [...cov.laptops.notCovered, ...cov.systems.notCovered].slice(0, 5).join(", ") }
    : { status: "supported", detail: cov.headline };
  out["platform:log_retention"] = !shortest.n ? { status: "supported", detail: "No retention period set: evidence and logs are kept until removed" }
    : shortest.days < 365 ? { status: "gap", detail: `A retention period of ${shortest.days} days deletes evidence before one year` }
    : { status: "supported", detail: `Shortest retention period ${shortest.days} days` };
  const overdue = breaches.filter((b) => b.board === "overdue" || b.board === "reported late");
  out["platform:breach_register"] = overdue.length ? { status: "gap", detail: `${overdue.length} breaches without the Board's report within 72 hours` }
    : { status: "supported", detail: breaches.length ? `${breaches.length} breaches recorded, all within 72 hours or still inside the clock` : "Register and 72-hour clock in place; no breaches recorded" };
  out["attest:backups"] = { status: "not assessed", detail: "Backups are outside ComplyOS's checks; attach your backup and restore test evidence" };
  return out;
}

const rank = { gap: 0, "not assessed": 1, supported: 2 };
export function controlStatus(control, status) {
  const parts = control.signals.map((s) => ({ signal: s, label: signals[s], ...status[s] }));
  const worst = parts.reduce((w, p) => (rank[p.status] < rank[w] ? p.status : w), "supported");
  return { ...control, status: worst, evidence: parts };
}

export async function customFrameworks(org) {
  const { rows } = await scopedQuery("assessment", org,
    "SELECT id, name, version, controls, uploaded_by, uploaded_at FROM org_frameworks WHERE organization_id=$1 AND removed_at IS NULL ORDER BY name", [org]);
  return rows.map((r) => ({ ...r, builtIn: false }));
}

export async function frameworkCoverage(org) {
  const [status, custom] = await Promise.all([signalStatus(org), customFrameworks(org)]);
  return [...builtIn, ...custom].map((f) => {
    const controls = f.controls.map((ctl) => controlStatus(ctl, status));
    return {
      ...f,
      controls,
      summary: {
        supported: controls.filter((x) => x.status === "supported").length,
        gaps: controls.filter((x) => x.status === "gap").length,
        notAssessed: controls.filter((x) => x.status === "not assessed").length,
      },
    };
  });
}

export async function saveFramework(admin, framework) {
  const f = validateFramework(framework);
  await scopedQuery("assessment", admin.organization_id,
    `INSERT INTO org_frameworks(organization_id,id,name,version,controls,uploaded_by) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (organization_id,id) DO UPDATE SET name=excluded.name, version=excluded.version, controls=excluded.controls,
       uploaded_by=excluded.uploaded_by, uploaded_at=clock_timestamp(), removed_at=NULL`,
    [admin.organization_id, f.id, f.name, f.version, JSON.stringify(f.controls), admin.name]);
  return { id: f.id, controls: f.controls.length };
}

export async function removeFramework(admin, id) {
  const r = await scopedQuery("assessment", admin.organization_id,
    "UPDATE org_frameworks SET removed_at=clock_timestamp() WHERE organization_id=$1 AND id=$2 AND removed_at IS NULL", [admin.organization_id, id]);
  return r.rowCount === 1;
}
