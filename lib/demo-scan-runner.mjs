// Presentation only: starts the real endpoint agent on a folder of this computer and streams it
// to the dashboard. Shared by the scan route (folder picker or typed path) and the re-check.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

export const running = (globalThis.__laptopScan ??= { child: null });
export const live = () => (globalThis.__liveAudit ??= freshLive());

export function freshLive() {
  return { root: null, planApproved: null, baseline: null, fixes: {}, verifying: null, verifiedAt: null, history: [] };
}

export function defaultFolder() {
  return join(process.cwd(), "demo_folder");
}

export function checkFolder(folder) {
  if (typeof folder !== "string" || !folder.trim() || !isAbsolute(folder.trim())) return null;
  const path = resolve(folder.trim());
  try { return statSync(path).isDirectory() ? path : null; } catch { return null; }
}

/** Why the agent cannot run here (no Python 3), or null. Checked once. */
export function agentProblem() {
  if (running.problem === undefined) {
    try { execFileSync("python3", ["--version"], { stdio: "ignore", timeout: 5000 }); running.problem = null; }
    catch { running.problem = "Python 3 is not installed where the dashboard runs. Run the live audit on the laptop itself with npm run demo:mock (not in Docker)."; }
  }
  return running.problem;
}

/** Starts the agent; returns false when a scan is already running. */
export function startScan(folder, host, pace = process.env.PACE ?? "0.3") {
  if (running.child) return false;
  const dir = mkdtempSync(join(tmpdir(), "complyos-scan-"));
  const config = join(dir, "device.json");
  writeFileSync(config, JSON.stringify({
    device: hostname().split(".")[0].toUpperCase(),
    key: randomBytes(32).toString("hex"),
    content_scan: { roots: [folder], max_file_mb: 20, ocr: true },
  }), { mode: 0o600 });
  const child = spawn("python3", ["collectors/content_scan.py", config, join(dir, "report.bundle"),
    "--live", `http://${host}/api/demo/laptop`, "--pace", String(pace)], { cwd: process.cwd(), stdio: "ignore" });
  running.child = child;
  live().root = folder;
  const finish = () => { running.child = null; rmSync(dir, { recursive: true, force: true }); };
  child.on("exit", finish);
  child.on("error", finish);
  return true;
}
