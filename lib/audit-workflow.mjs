// The live audit workflow: approved plan -> evidence per required system -> findings per
// check -> fixes -> signed report. Every step's status is computed from stored data.
import { randomUUID } from "node:crypto";
import { scopedQuery } from "./store.mjs";
import { catalog } from "./policy-planner.mjs";
import { leaverOverview } from "./leavers.mjs";
import { latestSharingReviews } from "./sharing-reviews.mjs";
import { latestDeviceScans } from "./device-scans.mjs";
import { listRemovals } from "./access-removals.mjs";
import { reportRegister } from "./audit-report.mjs";

const day = 24 * 3600 * 1000;
export const systemInfo = {
  hr: { name: "HR directory", how: "Included in each relay run (relay/run.mjs or relay/access-report.mjs)" },
  pg: { name: "PostgreSQL", how: "node relay/access-report.mjs policy.json hr-scope.json, then upload" },
  entra: { name: "Microsoft Entra ID", how: "node relay/entra-access.mjs hr-scope.json --upload" },
  aws: { name: "AWS IAM", how: "node relay/aws-access.mjs hr-scope.json aws-identities.json --sso --upload" },
  github: { name: "GitHub", how: "node relay/github-access.mjs hr-scope.json github-logins.json --repos --upload" },
  iga: { name: "Saviynt", how: "Set SAVIYNT_CONFIG and SAVIYNT_TOKEN for relay/access-report.mjs" },
  files: { name: "Microsoft 365", how: "node relay/m365-sharing.mjs --upload" },
  devices: { name: "Laptops", how: "Install the endpoint collectors (Windows BitLocker posture, content scan)" },
};

// Accept a plan only if every citation is a real line of the submitted documents.
export function validatePlan(plan, docs) {
  if (!Array.isArray(plan?.checks) || !plan.checks.length || plan.checks.length > 20) throw Error("The plan has no checks");
  if (!Array.isArray(docs) || !docs.length || docs.length > 8) throw Error("Include the policy documents");
  const lines = new Map(docs.flatMap((d) => String(d.text).split(/\r?\n/).map((t, i) => [d.name + "\u0000" + (i + 1), t.trim()])));
  const checks = plan.checks.map((c) => {
    if (!Object.hasOwn(catalog, c.id)) throw Error("Unknown check " + c.id);
    if (!Array.isArray(c.citations) || !c.citations.length) throw Error("Check " + c.id + " has no policy citation");
    for (const cit of c.citations)
      if (lines.get(cit.file + "\u0000" + cit.line) !== String(cit.quote).trim()) throw Error("A citation does not match the documents");
    return { id: c.id, title: catalog[c.id].title, needs: catalog[c.id].needs, citations: c.citations.map(({ file, line, quote }) => ({ file, line, quote })) };
  });
  return { checks, mode: plan.mode === "model" ? "model" : "rules", documents: docs.map((d) => d.name) };
}

export async function approvePlan(operator, { plan, docs }) {
  const valid = validatePlan(plan, docs);
  const id = randomUUID();
  await scopedQuery("assessment", operator.organization_id,
    "INSERT INTO audit_plans(organization_id,id,plan,documents,mode,approved_by) VALUES ($1,$2,$3,$4,$5,$6)",
    [operator.organization_id, id, JSON.stringify(valid.checks), JSON.stringify(valid.documents), valid.mode, operator.name]);
  return { id };
}

// Latest collection per source for every system. A system is only as fresh as its stalest
// source: one recent upload must not hide another source that stopped reporting.
async function latestCollections(org) {
  const q = (sql) => scopedQuery("assessment", org, sql, [org]).then((r) => r.rows);
  const [pg, hr, iga, leaver, sharing, posture, enrolled] = await Promise.all([
    q(`SELECT source, max(at) AS at FROM (
         SELECT source, observed_at AS at FROM access_reviews WHERE organization_id=$1
         UNION ALL SELECT source, collected_at FROM assessments WHERE organization_id=$1) x GROUP BY source`),
    // HR freshness is the HR export's own date carried in each report, not the database collection time.
    q(`SELECT source, max(at) AS at FROM (
         SELECT source, (report->>'hrObserved')::timestamptz AS at FROM access_reviews WHERE organization_id=$1 AND report ? 'hrObserved'
         UNION ALL SELECT source, (report->>'hrObserved')::timestamptz FROM leaver_access_reports
           WHERE organization_id=$1 AND report->>'hrObserved' IS NOT NULL) x GROUP BY source`),
    q(`SELECT source, max((report->'saviynt'->>'observedAt')::timestamptz) FILTER (WHERE report->'saviynt'->>'coverage'='observed') AS at,
         bool_or(report ? 'saviynt') AS configured
       FROM access_reviews WHERE organization_id=$1 GROUP BY source`),
    q("SELECT system, source, max(observed_at) AS at FROM leaver_access_reports WHERE organization_id=$1 GROUP BY system, source"),
    q("SELECT source, max(observed_at) AS at FROM sharing_reviews WHERE organization_id=$1 GROUP BY source"),
    // Laptop evidence is encryption posture only; a content scan says nothing about encryption.
    scopedQuery("evidence", org,
      `SELECT observation->>'source' AS source, max((observation->>'observed')::timestamptz) AS at FROM collected_evidence
       WHERE organization_id=$1 AND observation->>'collector' IN ('windows-posture/2','macos-posture/1','manageengine/1','jamf/1') GROUP BY 1`, [org]).then((r) => r.rows),
    q("SELECT device FROM device_keys WHERE organization_id=$1 AND revoked_at IS NULL"),
  ]);
  const system = (rows, expected = []) => {
    const sources = rows.map((r) => ({ source: r.source, at: r.at ? new Date(r.at) : null }));
    for (const name of expected) if (!sources.some((x) => x.source === name)) sources.push({ source: name, at: null });
    const dated = sources.filter((x) => x.at);
    return {
      at: dated.length ? new Date(Math.min(...dated.map((x) => x.at))) : null,
      sources,
      missing: sources.filter((x) => !x.at).map((x) => x.source),
    };
  };
  const igaConfigured = iga.filter((r) => r.configured);
  return {
    hr: system(hr), pg: system(pg),
    entra: system(leaver.filter((r) => r.system === "entra")),
    aws: system(leaver.filter((r) => r.system === "aws")),
    github: system(leaver.filter((r) => r.system === "github")),
    iga: { ...system(igaConfigured), configured: igaConfigured.length > 0 },
    files: system(sharing),
    // Every enrolled laptop must report posture; an enrolled laptop that never reported is missing.
    devices: system(posture, enrolled.map((d) => d.device)),
  };
}

async function laptopPosture(org) {
  const { rows } = await scopedQuery("evidence", org,
    `SELECT DISTINCT ON (observation->>'source') observation FROM collected_evidence
     WHERE organization_id=$1 AND observation->>'collector' IN ('windows-posture/2','macos-posture/1','manageengine/1','jamf/1')
     ORDER BY observation->>'source', observation->>'observed' DESC`, [org]);
  return rows.map(({ observation }) => ({
    device: observation.source,
    platform: observation.collector === "macos-posture/1" || /mac/i.test(observation.os ?? "") ? "macOS" : "Windows",
    via: observation.via ?? null,
    protection: observation.facts?.find((f) => ["bitlocker-os-volume", "filevault", "disk-encryption"].includes(f.signal))?.protection ?? "Unknown",
  }));
}

export async function auditStatus(organization, now = new Date()) {
  const { rows: plans } = await scopedQuery("assessment", organization,
    "SELECT id, plan, documents, mode, approved_by, approved_at FROM audit_plans WHERE organization_id=$1 ORDER BY approved_at DESC LIMIT 1",
    [organization]);
  const plan = plans[0] ?? null;
  const [collected, people, sharing, scans, posture, removals, reports] = await Promise.all([
    latestCollections(organization), leaverOverview(organization), latestSharingReviews(organization),
    latestDeviceScans(organization), laptopPosture(organization), listRemovals(organization), reportRegister(organization),
  ]);
  const needed = [...new Set((plan?.plan ?? []).flatMap((c) => c.needs))];
  const evidence = needed.map((id) => {
    const c = collected[id];
    const at = c.at;
    // Saviynt is optional only where no source has Saviynt configured; once configured it is tracked.
    const optional = id === "iga" && !c.configured;
    const state = optional ? "not configured"
      : !at ? "missing"
      : c.missing.length ? "incomplete"
      : plan && at < new Date(plan.approved_at) ? "before plan"
      : now - at > day ? "stale" : "collected";
    const stale = c.sources.filter((x) => x.at && now - x.at > day).map((x) => x.source);
    return { id, name: systemInfo[id].name, how: systemInfo[id].how, collectedAt: at, state, optional,
      sources: c.sources.length, missingSources: c.missing, staleSources: stale };
  });
  const openPeople = people.filter((p) => p.open > 0);
  const findings = (plan?.plan ?? []).map((c) => {
    const ready = c.needs.every((n) => { const e = evidence.find((x) => x.id === n); return e?.optional || e?.state === "collected"; });
    let open = 0, unknown = 0, detail = "";
    if (c.id === "database") {
      const rows = people.flatMap((p) => p.systems.filter((s) => s.system === "postgres"));
      open = rows.filter((s) => s.decision === "ACCESS_RETAINED").length;
      unknown = rows.filter((s) => s.decision === "UNKNOWN").length;
      detail = open + (open === 1 ? " database access path open" : " database access paths open");
    } else if (c.id === "identity") {
      const rows = people.flatMap((p) => p.systems.filter((s) => ["entra", "aws", "github"].includes(s.system)));
      open = rows.filter((s) => s.decision === "ACCESS_RETAINED").length;
      unknown = rows.filter((s) => s.decision === "UNKNOWN").length;
      detail = open + (open === 1 ? " directory, cloud or code account still active" : " directory, cloud or code accounts still active");
    } else if (c.id === "sharing") {
      open = sharing.reduce((n, s) => n + (s.summary?.withPersonalData ?? 0), 0);
      unknown = sharing.reduce((n, s) => n + (s.summary?.notInspected ?? 0), 0);
      detail = open + (open === 1 ? " public file contains personal data" : " public files contain personal data");
    } else if (c.id === "laptops") {
      open = posture.filter((d) => ["Unencrypted", "ProtectionOff"].includes(d.protection)).length;
      const silent = collected.devices.missing.length;
      unknown = posture.filter((d) => d.protection === "Unknown" || d.protection === "InProgress").length + silent;
      const dataLaptops = scans.filter((s) => (s.stats.with_findings ?? 0) > 0).length;
      detail = open + (open === 1 ? " laptop not encrypted" : " laptops not encrypted") +
        (silent ? "; " + silent + (silent === 1 ? " enrolled laptop has" : " enrolled laptops have") + " not reported" : "") +
        (dataLaptops ? "; " + dataLaptops + (dataLaptops === 1 ? " holds" : " hold") + " personal data or secrets" : "");
    }
    return { id: c.id, title: c.title, ready, open, unknown, detail };
  });
  const active = removals.filter((r) => ["proposed", "approved", "leased", "executed"].includes(r.state)).length;
  const verified = removals.filter((r) => r.state === "verified").length;
  const lastReport = reports[0] ?? null;
  const steps = {
    policies: plan ? "done" : "current",
    plan: plan ? "done" : "todo",
    collect: !plan ? "todo" : evidence.every((e) => e.optional || e.state === "collected") ? "done" : "current",
    findings: !plan ? "todo" : findings.every((f) => f.ready) ? "done" : "todo",
    // Every open finding in the plan keeps the fix step open, not only leavers' access.
    fix: !plan ? "todo" : openPeople.length || active || findings.some((f) => f.open > 0) ? "current"
      : findings.every((f) => f.ready && f.unknown === 0) ? "done" : "todo",
    report: lastReport && plan && new Date(lastReport.created_at) > new Date(plan.approved_at) ? "done" : "todo",
  };
  return {
    plan: plan && { id: plan.id, checks: plan.plan, documents: plan.documents, mode: plan.mode, approvedBy: plan.approved_by, approvedAt: plan.approved_at },
    evidence, findings,
    fixes: { peopleWithOpenAccess: openPeople.length, removalsInProgress: active, removalsVerified: verified, publicFiles: sharing.reduce((n, s) => n + (s.summary?.withPersonalData ?? 0), 0) },
    lastReport: lastReport && { id: lastReport.id, createdAt: lastReport.created_at, by: lastReport.generated_by },
    steps,
  };
}
