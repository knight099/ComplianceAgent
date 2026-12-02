// Presentation only: the six-step audit run on this laptop. Holds the approved plan, the scan the
// findings come from, and each fix (request, approval, quarantine, re-check). Fixes move real files
// into a quarantine folder in the presenter's home directory; "Start over" puts them back.
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { findingsOf, planChecks, reportOf, stepOf, team } from "../../../../lib/demo-live-audit.mjs";
import { people } from "../../../../lib/demo-laptop-policy.mjs";
import { agentProblem, freshLive, live, running, startScan } from "../../../../lib/demo-scan-runner.mjs";

export const dynamic = "force-dynamic";
const policyState = () => (globalThis.__laptopPolicy ??= { policy: null, person: "sam" });
const scanState = () => globalThis.__laptopLive ?? { run: 0, status: "waiting", events: [], progress: null, device: null };
const off = () => process.env.COMPLYOS_MOCK_DEMO !== "1";
const quarantineRoot = () => join(homedir(), "ComplyOS Quarantine");

function note(s, text) {
  s.history.push({ at: new Date().toISOString(), text });
}

// After the re-check scan finishes: each quarantined file must be gone from the folder.
function settle(s, scan) {
  if (!s.verifying || scan.run <= s.verifying.since || scan.status !== "done") return false;
  const seen = new Set(scan.events.filter((e) => e.type === "file").map((e) => e.file));
  let ok = 0, bad = 0;
  for (const [file, fix] of Object.entries(s.fixes)) {
    if (fix.status !== "executed" || fix.executedAt > s.verifying.at) continue;
    if (seen.has(file)) { fix.status = "failed"; bad++; } else { fix.status = "verified"; fix.verifiedAt = new Date().toISOString(); ok++; }
  }
  s.verifying = null;
  s.verifiedAt = new Date().toISOString();
  note(s, `Re-check finished: ${ok} fix${ok === 1 ? "" : "es"} confirmed${bad ? `, ${bad} still on the laptop` : ""}.`);
  return true;
}

function view() {
  const s = live();
  settle(s, scanState());
  const p = policyState();
  const scan = scanState();
  const state = { ...s, policy: p.policy, person: p.person };
  const findings = s.baseline ? findingsOf(s.baseline.events, s.baseline.person, s.baseline.policy).map((f) => ({ ...f, fix: s.fixes[f.file] ?? null })) : [];
  const report = reportOf(state);
  const fingerprint = report ? createHash("sha256").update(JSON.stringify(report)).digest("hex") : null;
  return {
    step: stepOf(state),
    policy: p.policy, person: p.person, people, team,
    checks: planChecks(p.policy),
    planApproved: s.planApproved,
    root: s.root ? basename(s.root) : null,
    scan: { run: scan.run, status: scan.status, device: scan.device, running: Boolean(running.child) },
    baseline: s.baseline ? { at: s.baseline.at, run: s.baseline.run, person: s.baseline.person, policy: s.baseline.policy.name, stats: s.baseline.stats } : null,
    findings,
    verifying: s.verifying,
    verifiedAt: s.verifiedAt,
    history: s.history,
    report: report && { ...report, fingerprint },
  };
}

// The file a finding points at, inside the scanned folder. Refuses anything that leaves it.
function sourcePath(s, label) {
  if (!s.root || !/^folder-1\//.test(label)) return null;
  const rel = label.slice("folder-1/".length);
  const path = resolve(s.root, rel);
  if (!path.startsWith(s.root + sep)) return null;
  return { path, rel };
}

function move(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  try { renameSync(from, to); } catch (e) {
    if (e.code !== "EXDEV") throw e;
    cpSync(from, to); rmSync(from);
  }
}

function restoreAll(s) {
  let restored = 0;
  for (const fix of Object.values(s.fixes)) {
    if (!fix.movedTo || fix.restored) continue;
    if (existsSync(fix.movedTo) && !existsSync(fix.from)) { move(fix.movedTo, fix.from); restored++; }
    fix.restored = true;
  }
  return restored;
}

export async function GET() {
  if (off()) return new Response(null, { status: 404 });
  return Response.json(view(), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req) {
  if (off()) return new Response(null, { status: 404 });
  const host = req.headers.get("host") ?? "";
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) || req.headers.get("origin") !== "http://" + host)
    return new Response(null, { status: 403 });
  const body = await req.json().catch(() => ({}));
  // Several findings at once (the bulk buttons): the same action for each, in one request.
  const list = Array.isArray(body.files) ? body.files.slice(0, 500) : [body.file];
  for (const file of list) {
    const refused = apply({ ...body, file }, host);
    if (refused) return refused;
  }
  return Response.json(view());
}

// Applies one action; returns a Response only when it is refused.
function apply(body, host) {
  const s = live();
  const p = policyState();
  const scan = scanState();
  const fail = (error, status = 422) => Response.json({ error }, { status });
  const findings = () => (s.baseline ? findingsOf(s.baseline.events, s.baseline.person, s.baseline.policy) : []);

  switch (body.action) {
    case "approve-plan": {
      if (!p.policy) return fail("Upload the policy first.");
      s.planApproved = { by: team.requester.name, at: new Date().toISOString(), checks: p.policy.rules.length, person: p.person };
      note(s, `${team.requester.name} approved the audit plan: ${p.policy.rules.length} checks from ${p.policy.name}.`);
      break;
    }
    case "baseline": {
      if (!s.planApproved) return fail("Approve the plan first.");
      if (scan.status !== "done" || !s.root) return fail("Wait for the scan to finish.");
      Object.assign(s, { baseline: null, fixes: {}, verifying: null, verifiedAt: null });
      s.baseline = {
        at: scan.updated ?? new Date().toISOString(), run: scan.run, device: scan.device, folder: basename(s.root),
        person: p.person, policy: p.policy, events: scan.events.filter((e) => e.type === "file"), stats: scan.progress?.stats ?? {},
      };
      note(s, `Audit run on ${scan.device ?? "this laptop"}: ${s.baseline.events.length} files read, ${findings().length} findings.`);
      break;
    }
    case "request-fix": {
      const f = findings().find((x) => x.file === body.file);
      if (!f) return fail("That finding is not in this audit.");
      if (s.fixes[f.file] && s.fixes[f.file].status !== "failed") return fail("A fix is already in progress.");
      const kind = body.fix === "exception" ? "exception" : "quarantine";
      const reason = String(body.reason ?? "").slice(0, 200).trim();
      if (kind === "exception" && !reason) return fail("Give a reason for the exception.");
      s.fixes[f.file] = { action: kind, reason, status: "requested", requestedBy: team.requester.name, requestedAt: new Date().toISOString() };
      note(s, `${team.requester.name} asked to ${kind === "quarantine" ? "quarantine" : "approve an exception for"} ${f.name}.`);
      break;
    }
    case "approve-fix": {
      const fix = s.fixes[body.file];
      if (!fix || fix.status !== "requested") return fail("Nothing to approve.");
      Object.assign(fix, { status: "approved", approvedBy: team.approver.name, approvedAt: new Date().toISOString() });
      note(s, `${team.approver.name} approved: ${fix.action} for ${body.file.replace(/^folder-\d+\//, "")}.`);
      break;
    }
    case "execute-fix": {
      const fix = s.fixes[body.file];
      if (!fix || fix.status !== "approved") return fail("The fix needs a second person's approval first.");
      const name = body.file.replace(/^folder-\d+\//, "");
      if (fix.action === "exception") {
        Object.assign(fix, { status: "accepted", executedAt: new Date().toISOString() });
        note(s, `Exception recorded for ${name}: ${fix.reason}`);
        break;
      }
      const src = sourcePath(s, body.file);
      if (!src) return fail("That file is outside the scanned folder.");
      let st;
      try { st = lstatSync(src.path); } catch { return fail("The file is no longer there. Re-check to confirm."); }
      if (!st.isFile()) return fail("Only regular files are moved.");
      const stamp = s.baseline.at.replace(/[:.]/g, "-");
      const dest = join(quarantineRoot(), stamp, relative(s.root, src.path));
      try { move(src.path, dest); } catch (e) { return fail("Could not move the file: " + e.code); }
      Object.assign(fix, { status: "executed", executedAt: new Date().toISOString(), from: src.path, movedTo: dest, quarantine: join("~", "ComplyOS Quarantine", stamp, src.rel) });
      note(s, `${name} moved off the scanned folder into the quarantine folder.`);
      break;
    }
    case "verify": {
      const pending = Object.values(s.fixes).some((f) => f.status === "executed");
      if (!pending) return fail("Carry out a fix first.");
      if (!s.root) return fail("No scanned folder.");
      if (agentProblem()) return fail(agentProblem(), 503);
      if (!startScan(s.root, host, 0.05)) return fail("A scan is already running.", 409);
      s.verifying = { since: scan.run, at: new Date().toISOString() };
      note(s, "Independent re-check started: the agent scans the folder again.");
      break;
    }
    case "check": {
      if (!s.verifying) break;
      if (!settle(s, scan)) return fail("The re-check is still running.", 409);
      break;
    }
    case "restore": {
      const n = restoreAll(s);
      note(s, `${n} quarantined file${n === 1 ? "" : "s"} put back.`);
      break;
    }
    case "reset": {
      restoreAll(s);
      globalThis.__liveAudit = freshLive();
      p.policy = null;
      p.person = "sam";
      if (globalThis.__laptopLive) Object.assign(globalThis.__laptopLive, { status: "waiting", events: [], progress: null, device: null, run: globalThis.__laptopLive.run + 1 });
      break;
    }
    default:
      return fail("Unknown action.", 400);
  }
  return null;
}
