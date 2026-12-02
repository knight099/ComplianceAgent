// Presentation only: the demo server runs on the presenter's own laptop, so "Choose a folder"
// opens the operating system's folder picker and starts the real endpoint agent on that folder.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, join } from "node:path";

export const dynamic = "force-dynamic";
const running = (globalThis.__laptopScan ??= { child: null });

function pick() {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["osascript", ["-e", 'tell application "System Events" to activate', "-e",
          'POSIX path of (choose folder with prompt "Choose a folder to scan")']]
      : ["zenity", ["--file-selection", "--directory", "--title=Choose a folder to scan"]];
  return new Promise((resolve) =>
    execFile(cmd, args, { timeout: 180000 }, (err, out) => resolve(err ? null : out.trim().replace(/\/$/, "") || null)),
  );
}

export async function POST(req) {
  if (process.env.COMPLYOS_MOCK_DEMO !== "1") return new Response(null, { status: 404 });
  const url = new URL(req.url);
  const host = req.headers.get("host") ?? "";
  // Only from this computer, and only from this site's own page.
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) || req.headers.get("origin") !== "http://" + host)
    return new Response(null, { status: 403 });
  if (running.child) return Response.json({ error: "A scan is already running." }, { status: 409 });

  const folder = await pick();
  if (!folder) return Response.json({ cancelled: true });

  const dir = mkdtempSync(join(tmpdir(), "complyos-scan-"));
  const config = join(dir, "device.json");
  writeFileSync(config, JSON.stringify({
    device: hostname().split(".")[0].toUpperCase(),
    key: randomBytes(32).toString("hex"),
    content_scan: { roots: [folder], max_file_mb: 20, ocr: true },
  }), { mode: 0o600 });
  const child = spawn("python3", ["collectors/content_scan.py", config, join(dir, "report.bundle"),
    "--live", `http://${host}/api/demo/laptop`, "--pace", process.env.PACE ?? "0.3"],
    { cwd: process.cwd(), stdio: "ignore" });
  running.child = child;
  const finish = () => { running.child = null; rmSync(dir, { recursive: true, force: true }); };
  child.on("exit", finish);
  child.on("error", finish);
  return Response.json({ folder: basename(folder), started: true });
}

export async function DELETE(req) {
  if (process.env.COMPLYOS_MOCK_DEMO !== "1") return new Response(null, { status: 404 });
  const host = req.headers.get("host") ?? "";
  if (req.headers.get("origin") !== "http://" + host) return new Response(null, { status: 403 });
  running.child?.kill();
  return Response.json({ ok: true });
}
