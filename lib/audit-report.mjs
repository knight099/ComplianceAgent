// Builds, signs and registers the audit report PDF for one organization.
import { randomUUID } from "node:crypto";
import { scopedQuery } from "./store.mjs";
import { leaverOverview } from "./leavers.mjs";
import { listRemovals } from "./access-removals.mjs";
import { latestSharingReviews } from "./sharing-reviews.mjs";
import { latestDeviceScans } from "./device-scans.mjs";
import { recentAiActivity } from "./ai-activity.mjs";
import { PdfReport } from "./pdf.mjs";
import { signReport, signingKey } from "./report-signing.mjs";
import { checkpointVault, verifyVault } from "./evidence-vault.mjs";
import { frameworkCoverage } from "./frameworks.mjs";
import { classificationOverview } from "./data-classification.mjs";
import { formatRows } from "./format-rows.mjs";
import { RULESET_VERSION } from "./agent/privacy-guard.mjs";
import { latestOAuthApps } from "./oauth-apps.mjs";
import { canaryResults, coverage as coverageOf } from "./coverage.mjs";
import { impactEstimate, listBreaches } from "./breaches.mjs";

const systemNames = { postgres: "PostgreSQL", github: "GitHub", aws: "AWS", entra: "Entra ID", m365: "Microsoft 365", mysql: "MySQL", sqlserver: "SQL Server", okta: "Okta", ad: "Active Directory", snowflake: "Snowflake" };
const stateNames = {
  proposed: "Waiting for approval", approved: "Approved", leased: "Being executed", executed: "Executed, awaiting re-check",
  verified: "Removed and verified", rejected: "Rejected", failed: "Failed", reopened: "Re-check found access", expired: "Approval expired",
};
const day = (t) => (t ? new Date(t).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "-");

export async function gatherAuditData(organization) {
  const [people, removals, sharing, laptops, ai, reviews, leaverReports, apps] = await Promise.all([
    leaverOverview(organization),
    listRemovals(organization),
    latestSharingReviews(organization),
    latestDeviceScans(organization),
    recentAiActivity(organization, 500),
    scopedQuery("assessment", organization,
      "SELECT id, source, observed_at FROM access_reviews WHERE organization_id=$1 ORDER BY observed_at DESC LIMIT 50", [organization]).then((r) => r.rows),
    scopedQuery("assessment", organization,
      `SELECT DISTINCT ON (system, source) id, system, source, observed_at, report->'coverage' AS coverage, report->'errors' AS errors, report->'storage' AS storage
       FROM leaver_access_reports WHERE organization_id=$1 ORDER BY system, source, observed_at DESC`, [organization]).then((r) => r.rows),
    latestOAuthApps(organization),
  ]);
  return { people, removals, sharing, laptops, ai, reviews, leaverReports, apps };
}

export function summarize(data) {
  const count = (state) => data.removals.filter((r) => r.state === state).length;
  return {
    peopleWithOpenAccess: data.people.filter((p) => p.open > 0).length,
    peopleNeedingEvidence: data.people.filter((p) => p.status === "needs evidence").length,
    openAccessPaths: data.people.reduce((n, p) => n + p.open, 0),
    removalsVerified: count("verified"),
    removalsInProgress: ["proposed", "approved", "leased", "executed"].reduce((n, s) => n + count(s), 0),
    removalsFailedOrReopened: count("failed") + count("reopened"),
    publicFilesWithPersonalData: data.sharing.reduce((n, s) => n + (s.summary?.withPersonalData ?? 0), 0),
    laptopsWithFindings: data.laptops.filter((l) => (l.stats.with_findings ?? 0) > 0).length,
    highRiskApps: (data.apps ?? []).reduce((n, r) => n + r.apps.filter((a) => a.risk === "high").length, 0),
    aiRequests: data.ai.length,
  };
}

export function renderAuditPdf(data, { organization, generatedBy, reportId, keyId, vault = null, frameworks = [], classifications = [], coverage = null, canaries = [], breaches = [], impact = null, now = new Date() }) {
  const s = summarize(data);
  const pdf = new PdfReport({ title: "ComplyOS audit report " + reportId, footer: "ComplyOS audit report " + reportId });
  pdf.heading("Access and data protection audit report");
  pdf.paragraph(`Organization: ${organization}`);
  pdf.paragraph(`Generated: ${day(now)} by ${generatedBy}`);
  pdf.paragraph(`Report ID: ${reportId} - signing key ${keyId} (Ed25519) - detection ruleset ${RULESET_VERSION}`);
  pdf.paragraph(
    "Method: evidence was collected read-only from the connected systems. Every access removal needed a request and a second person's approval, " +
      "and is marked removed only after a later, independent collection confirmed it. Results marked unknown were not assumed to be clean.",
    { size: 9 },
  );

  // Coverage first: every number below is only as complete as this.
  if (coverage) {
    pdf.heading("Coverage", 2);
    pdf.paragraph(coverage.headline + ".", { size: 11 });
    pdf.paragraph(`Systems known from enrolment, the endpoint manager, relay credentials, team assignments and past evidence. ` +
      `A laptop counts with encryption evidence from the last ${coverage.windows.laptopPostureDays} days; a data system with a collection from the last ${coverage.windows.systemDays} days. ` +
      "Known systems without recent evidence stay in the count and are listed below.", { size: 9 });
    pdf.table(["Kind", "Estimated", "Covered", "Not covered"], [
      ["Laptops (encryption)", coverage.laptops.estimated, coverage.laptops.posture, coverage.laptops.notCovered.join(", ") || "-"],
      ["Laptops (data scan, " + coverage.windows.laptopScanDays + " days)", coverage.laptops.estimated, coverage.laptops.scanned, "-"],
      ["Data systems", coverage.systems.estimated, coverage.systems.covered, coverage.systems.notCovered.join(", ") || "-"],
    ], [1.6, 0.8, 0.8, 3.6]);
    if (canaries.length) {
      pdf.paragraph("Canary tests: test values the organization planted in known places. A miss means the scan has a blind spot there.", { size: 9 });
      pdf.table(["System", "Location", "Planted value kind", "Planted", "Result"], canaries.map((c) => [
        c.source, c.location, c.category, day(c.planted_at), c.result === "waiting" ? "Not scanned since planting" : c.result === "found" ? "Found " + day(c.scannedAt) : "MISSED " + day(c.scannedAt),
      ]), [1.4, 2, 1.1, 1.3, 1.6]);
    }
  }

  pdf.heading("Summary", 2);
  pdf.table(["Measure", "Value"], [
    ["People with open access", s.peopleWithOpenAccess],
    ["Open access paths", s.openAccessPaths],
    ["People where evidence is missing", s.peopleNeedingEvidence],
    ["Removals verified", s.removalsVerified],
    ["Removals in progress", s.removalsInProgress],
    ["Removals failed or reopened", s.removalsFailedOrReopened],
    ["Public Microsoft 365 files with personal data", s.publicFilesWithPersonalData],
    ["Laptops with personal data or secrets in scanned folders", s.laptopsWithFindings],
    ["High-risk apps with OAuth access to Microsoft 365", s.highRiskApps],
    ["AI requests in the log (latest 500)", s.aiRequests],
  ], [3, 1]);

  pdf.heading("Open access by person", 2);
  const open = data.people.flatMap((p) => p.systems.filter((x) => x.decision !== "NO_ACCESS").map((x) => [
    p.employeeId, systemNames[x.system] + " (" + x.source + ")", x.account ?? "-",
    x.decision === "ACCESS_RETAINED" ? x.paths.join("; ") : "Unknown: " + (x.reason ?? ""),
    x.removal ? stateNames[x.removal.state] : "-", day(x.observedAt),
  ]));
  pdf.table(["Person", "System", "Account", "Access", "Removal", "Checked"], open, [1.1, 1.6, 1.3, 2.8, 1.4, 1.3]);

  pdf.heading("Removal log", 2);
  pdf.table(["Target", "Action", "Requested", "Approved", "Executed", "Result"], data.removals.map((r) => [
    r.system === "m365" ? "File " + (r.target?.name ?? r.account) + " - Microsoft 365" : r.employee + " - " + systemNames[r.system] + " " + r.account,
    r.action + (r.receipt?.detail ? ": " + r.receipt.detail : ""),
    r.proposer + " " + day(r.created_at),
    r.approver ? r.approver + " " + day(r.decided_at) : "-",
    day(r.executed_at),
    stateNames[r.state] + (r.verified_at ? " " + day(r.verified_at) : "") + (r.verification_report ? " (evidence " + r.verification_report.slice(0, 12) + ")" : ""),
  ]), [2, 2.4, 1.4, 1.4, 1.2, 1.8]);

  pdf.heading("Microsoft 365 files shared with anyone", 2);
  pdf.table(["File", "Location", "Contains", "Link", "Fix"], data.sharing.flatMap((r) => r.findings.map((f) => [
    f.name, f.site + " / " + f.library,
    f.categories ? Object.entries(f.categories).map(([k, v]) => k + " x" + v).join(", ") || "No personal data found" : "Not inspected: " + (f.reason ?? ""),
    f.links.map((l) => (l.type === "edit" ? "edit" : "view") + (l.expires ? " until " + l.expires.slice(0, 10) : ", no expiry")).join("; "),
    f.fix ? stateNames[f.fix.state] : "-",
  ])), [2, 1.8, 2.2, 1.4, 1.4]);

  if (data.apps?.length) {
    pdf.heading("Apps with OAuth access to Microsoft 365", 2);
    pdf.paragraph("Apps outside Microsoft that hold consent in the tenant. High risk: mail, files, the directory or chat, or permissions that act " +
      "without a signed-in user, or an unverified third party with data access. Per-user consents are shown as counts.", { size: 9 });
    pdf.table(["App", "Publisher", "Risk", "Why", "Consent"], data.apps.flatMap((r) => r.apps.filter((a) => a.risk !== "low").map((a) => [
      a.name, (a.publisher ?? "-") + " (" + a.owner + (a.owner === "third-party" && !a.verifiedPublisher ? ", unverified" : "") + ")", a.risk,
      a.reasons.join("; "), a.delegated.map((d) => (d.allUsers ? "all users" : d.users + " users")).join(", ") || (a.application.length ? "application" : "-"),
    ])), [1.6, 1.6, 0.6, 3, 1]);
  }

  const storage = data.leaverReports.filter((r) => r.storage?.length);
  if (storage.length) {
    pdf.heading("S3 bucket protection", 2);
    pdf.table(["Account", "Bucket", "Default encryption", "Public access block"], storage.flatMap((r) => r.storage.map((b) => [
      r.source, b.bucket, b.encryption, b.publicAccessBlocked === null ? "unknown" : b.publicAccessBlocked ? "on" : "NOT fully blocked",
    ])), [1.4, 2.4, 1.2, 1.4]);
  }

  pdf.heading("Laptop data scans", 2);
  pdf.paragraph("Counts only. File contents and matched values never leave the laptop. \"Confirmed\" counts are values that passed " +
    "their checksum or structure check and are named by nearby words; the rest are candidates for review. Counts cover production files, " +
    "each distinct file once; duplicate copies and test, backup and archive folders are listed separately.", { size: 9 });
  pdf.table(["Laptop", "Owner", "Inspected", "With findings", "Password-protected", "Confirmed / to review", "Scanned"], data.laptops.map((l) => [
    l.device, l.owner ?? "-", l.stats.inspected ?? 0, l.stats.with_findings ?? 0, l.stats.password_protected ?? "-",
    Object.entries(l.totals).map(([k, v]) => {
      const high = l.confidence?.[k]?.high;
      return high === undefined ? k + " " + v : `${k} ${high} / ${v - high}`;
    }).join(", ") || "-", day(l.observed) + (l.partial ? " (partial)" : "") +
      (l.stats.duplicates ? "; " + l.stats.duplicates + " duplicates" : "") +
      Object.entries(l.otherTotals ?? {}).map(([env, t]) => "; " + env + " " + Object.values(t).reduce((a, b) => a + b, 0)).join(""),
  ]), [1.1, 0.9, 0.8, 0.9, 0.9, 2.6, 1.4]);

  pdf.heading("Coverage gaps", 2);
  const gaps = [
    ...data.leaverReports.flatMap((r) => Object.entries(r.coverage ?? {}).filter(([, ok]) => ok === false)
      .map(([k]) => [systemNames[r.system] + " " + r.source, k + " not fully read"])),
    ...data.sharing.filter((r) => !r.coverage?.complete).map((r) => ["Microsoft 365 " + r.source, "scan incomplete"]),
    ...data.laptops.filter((l) => l.partial).map((l) => ["Laptop " + l.device, "scan stopped at its time or file limit"]),
    ...data.people.flatMap((p) => p.systems.filter((x) => x.decision === "UNKNOWN").map((x) => [p.employeeId + " " + systemNames[x.system], x.reason ?? "unknown"])),
  ];
  pdf.table(["Where", "Gap"], gaps, [2, 3]);

  pdf.heading("AI use", 2);
  const byOp = {};
  for (const a of data.ai) {
    const k = a.operation + " / " + a.mode;
    byOp[k] = byOp[k] ?? { n: 0, masked: 0 };
    byOp[k].n++;
    byOp[k].masked += a.masked;
  }
  pdf.paragraph("AI only read masked or aliased data. Recommendations were proposals; no AI output changed any system.", { size: 9 });
  pdf.table(["Operation / mode", "Requests", "Values masked before sending"], Object.entries(byOp).map(([k, v]) => [k, v.n, v.masked]), [3, 1, 2]);

  pdf.heading("Evidence index", 2);
  pdf.paragraph("Each row is a stored, hash-identified collection. The ID is the SHA-256 of the evidence as received.", { size: 9 });
  pdf.table(["Type", "Source", "Collected", "Evidence ID (SHA-256)"], [
    ...data.leaverReports.map((r) => ["Leaver check (" + systemNames[r.system] + ")", r.source, day(r.observed_at), r.id]),
    ...data.sharing.map((r) => ["Sharing review", r.source, day(r.observedAt), r.id]),
    ...data.reviews.map((r) => ["Database access review", r.source, day(r.observed_at), r.id]),
    ...data.laptops.map((l) => ["Laptop scan", l.device, day(l.observed), l.receipt]),
    ...(data.apps ?? []).map((r) => ["App inventory", r.source, day(r.observedAt), r.id]),
  ], [1, 1.2, 1, 4.6]);

  if (classifications.length) {
    pdf.heading("Data map", 2);
    pdf.paragraph("Sensitive data found by checking names and sampled values on the relay. Values never left the customer network.", { size: 9 });
    pdf.paragraph(classifications.map((c) => `${c.source}: ${c.confirmed ?? 0} confirmed, ${c.needsReview ?? 0} to review` +
      (c.ruleset ? ` (detection ruleset ${c.ruleset})` : "")).join(". ") + ".", { size: 9 });
    pdf.paragraph("Rows: rows holding at least one confirmed identifier, estimated from a random sample with a 95% interval " +
      "(exact when the whole table was read). The unit is rows, not people.", { size: 9 });
    pdf.table(["Location", "Class", "Contains", "Confidence", "Rows", "Protection", "Access reviewed"], classifications.flatMap((c) => c.entries.map((e) => [
      c.source + " " + e.location, e.level, e.categories.join(", "), e.confidence ?? "-", e.volume ? formatRows(e.volume.confirmed) : "-",
      protectionLine(e.protection), e.reviewed === null ? "n/a" : e.reviewed ? "yes" : "NO",
    ])), [1.7, 0.7, 1.4, 0.9, 1.4, 1.5, 0.6]);
    const conns = classifications.filter((c) => c.protection?.connection);
    if (conns.length) pdf.paragraph("Database connections: " + conns.map((c) => c.source + " " + (c.protection.connection.tls ? "encrypted (TLS)" : c.protection.connection.tls === false ? "NOT encrypted" : "unknown")).join("; ") + ".", { size: 9 });
  }
  for (const f of frameworks) {
    pdf.heading(`Framework coverage: ${f.name} ${f.version}`, 2);
    pdf.paragraph(`${f.summary.supported} controls supported, ${f.summary.gaps} with gaps, ${f.summary.notAssessed} not assessed. ` +
      (f.builtIn ? "Mapping suggested by ComplyOS; confirm with your auditor." : "Mapping provided by the organization.") + (f.note ? " " + f.note : ""), { size: 9 });
    pdf.table(["Control", "Status", "Evidence"], f.controls.map((c) => [c.id + " " + c.title, c.status,
      c.evidence.map((e) => e.status + ": " + e.label + " (" + e.detail + ")").join("; ")]), [2.2, 0.9, 4]);
  }
  if (impact?.systems.length) {
    pdf.heading("Breach impact estimate", 2);
    pdf.paragraph("If a system were breached, how much personal data could be exposed, from the latest evidence. Databases: rows holding at least " +
      "one confirmed identifier in production tables, with a 95% interval (rows, not people). Laptops: distinct identifiers in production files. " +
      "Test, backup and archive copies are not included.", { size: 9 });
    pdf.table(["System", "Kind", "Estimate", "Evidence from"], impact.systems.map((x) => [
      x.system, x.kind,
      x.kind === "database" ? formatRows(x.rows) + (x.otherCopies.length ? "; plus " + x.otherCopies.length + " test/backup/archive copies" : "")
        : x.kind === "laptop" ? (x.distinct ? Object.entries(x.distinct).map(([k, v]) => k + " " + v).join(", ") || "none" : "matches only: " + (Object.entries(x.totals).map(([k, v]) => k + " " + v).join(", ") || "none"))
        : x.publicFilesWithPersonalData + " public files with personal data",
      day(x.observedAt),
    ]), [1.6, 0.8, 3.6, 1.2]);
  }
  if (breaches.length) {
    pdf.heading("Personal data breaches", 2);
    pdf.table(["Breach", "Discovered", "Board report due", "Board", "Data Principals", "Systems"], breaches.map((b) => [
      b.title, day(b.discovered_at), day(b.deadline), b.board + (b.board_notified_at ? " " + day(b.board_notified_at) : ""),
      b.principals_notified_at ? day(b.principals_notified_at) : "not yet", b.systems.join(", ") || "-",
    ]), [1.6, 1.1, 1.1, 1.3, 1.1, 1.5]);
  }
  if (vault) {
    pdf.heading("Evidence vault", 2);
    pdf.paragraph(
      `All evidence, decisions and settings changes are chained in the evidence vault. At the time of this report the vault held ${vault.seq} entries ` +
        `with head hash ${vault.head}, sealed by a signed checkpoint (key ${vault.keyId}). The vault ${vault.valid ? "verified intact" : "FAILED verification"} when this report was generated. ` +
        "Auditors can export the vault (GET /api/v1/evidence-vault?export=1) and check it offline with scripts/verify-vault.mjs.",
      { size: 9 },
    );
  }
  pdf.heading("How to verify this report", 2);
  pdf.paragraph(
    "This PDF is signed with Ed25519. The signature, the SHA-256 of this file and the public key are available from ComplyOS " +
      "(Reports > Audit report register, or GET /api/v1/reports/audit?id=" + reportId + "&format=signature and /api/v1/reports/signing-key). " +
      "Verify offline with: node scripts/verify-report.mjs report.pdf signature.json public-key.pem. Any change to the file breaks the signature.",
    { size: 9 },
  );
  return { pdf: pdf.toBuffer(), summary: coverage ? { ...s, coverage: { estimated: coverage.estimated, covered: coverage.covered } } : s };
}

function protectionLine(p) {
  if (!p) return "-";
  const has = [p.rowSecurity && "RLS", p.maskedColumns?.length && "masked", p.columnGrants?.length && "column grants", p.binaryColumns?.length && "binary"].filter(Boolean);
  return (has.join(", ") || "none") + (p.unprotectedColumns?.length ? "; in clear: " + p.unprotectedColumns.join(", ") : "");
}

export async function createAuditReport(organization, generatedBy) {
  const reportId = randomUUID();
  const data = await gatherAuditData(organization);
  const { keyId } = signingKey();
  const check = await verifyVault(organization);
  const sealed = await checkpointVault(organization, generatedBy);
  const vault = sealed ? { ...sealed, valid: check.valid } : null;
  const [frameworks, classifications, coverage, canaries, breaches, impact] = await Promise.all([
    frameworkCoverage(organization), classificationOverview(organization), coverageOf(organization), canaryResults(organization),
    listBreaches(organization), impactEstimate(organization),
  ]);
  const { pdf, summary } = renderAuditPdf(data, { organization, generatedBy, reportId, keyId, vault, frameworks, classifications, coverage, canaries, breaches, impact });
  const signed = signReport(pdf);
  await scopedQuery("assessment", organization,
    `INSERT INTO audit_reports(organization_id,id,sha256,signature,key_id,generated_by,summary) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [organization, reportId, signed.sha256, signed.signature, signed.keyId, generatedBy, JSON.stringify(summary)]);
  return { id: reportId, pdf, ...signed, summary };
}

export async function reportRegister(organization) {
  const { rows } = await scopedQuery("assessment", organization,
    "SELECT id, sha256, signature, key_id, generated_by, summary, created_at FROM audit_reports WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 200",
    [organization]);
  return rows;
}
