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

async function latestCollections(org) {
  const q = (sql) => scopedQuery("assessment", org, sql, [org]).then((r) => r.rows);
  const [reviews, assessments, leaver, sharing, posture] = await Promise.all([
    q("SELECT max(observed_at) AS at FROM access_reviews WHERE organization_id=$1"),
    q("SELECT max(collected_at) AS at FROM assessments WHERE organization_id=$1"),
    q("SELECT system, max(observed_at) AS at FROM leaver_access_reports WHERE organization_id=$1 GROUP BY system"),
    q("SELECT max(observed_at) AS at FROM sharing_reviews WHERE organization_id=$1"),
    scopedQuery("evidence", org,
      "SELECT max((observation->>'observed')::timestamptz) AS at FROM collected_evidence WHERE organization_id=$1 AND observation->>'collector' IN ('windows-posture/2','macos-posture/1','content-scan/1')",
      [org]).then((r) => r.rows),
  ]);
  const max = (...ts) => ts.filter(Boolean).map((t) => new Date(t)).sort((a, b) => b - a)[0] ?? null;
  const bySystem = Object.fromEntries(leaver.map((r) => [r.system, r.at]));
  const db = max(reviews[0]?.at, assessments[0]?.at);
  return { hr: db, pg: db, entra: bySystem.entra ?? null, aws: bySystem.aws ?? null, github: bySystem.github ?? null, iga: null, files: sharing[0]?.at ?? null, devices: posture[0]?.at ?? null };
}

async function laptopPosture(org) {
  const { rows } = await scopedQuery("evidence", org,
    `SELECT DISTINCT ON (observation->>'source') observation FROM collected_evidence
     WHERE organization_id=$1 AND observation->>'collector' IN ('windows-posture/2','macos-posture/1')
     ORDER BY observation->>'source', observation->>'observed' DESC`, [org]);
  return rows.map(({ observation }) => ({
    device: observation.source,
    platform: observation.collector === "macos-posture/1" ? "macOS" : "Windows",
    protection: observation.facts?.find((f) => f.signal === "bitlocker-os-volume" || f.signal === "filevault")?.protection ?? "Unknown",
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
    const at = collected[id];
    const state = !at ? "missing" : plan && new Date(at) < new Date(plan.approved_at) ? "before plan" : now - new Date(at) > day ? "stale" : "collected";
    return { id, name: systemInfo[id].name, how: systemInfo[id].how, collectedAt: at, state, optional: id === "iga" };
  });
  const openPeople = people.filter((p) => p.open > 0);
  const findings = (plan?.plan ?? []).map((c) => {
    const ready = c.needs.every((n) => n === "iga" || evidence.find((e) => e.id === n)?.state === "collected");
    let open = 0, unknown = 0, detail = "";
    if (c.id === "database") {
      const rows = people.flatMap((p) => p.systems.filter((s) => s.system === "postgres"));
      open = rows.filter((s) => s.decision === "ACCESS_RETAINED").length;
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
      unknown = posture.filter((d) => d.protection === "Unknown" || d.protection === "InProgress").length;
      const dataLaptops = scans.filter((s) => (s.stats.with_findings ?? 0) > 0).length;
      detail = open + (open === 1 ? " laptop not encrypted" : " laptops not encrypted") + (dataLaptops ? "; " + dataLaptops + (dataLaptops === 1 ? " holds" : " hold") + " personal data or secrets" : "");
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
    fix: !plan ? "todo" : openPeople.length || active ? "current" : "done",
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
