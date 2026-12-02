// Presentation only: the demo server runs on the presenter's own laptop. "Choose a folder" opens the
// operating system's folder picker; a typed path works too. Either starts the real endpoint agent.
import { execFile } from "node:child_process";
import { basename } from "node:path";
import { agentProblem, checkFolder, defaultFolder, live, running, startScan } from "../../../../../lib/demo-scan-runner.mjs";

export const dynamic = "force-dynamic";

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

const local = (req) => {
  const host = req.headers.get("host") ?? "";
  // Only from this computer, and only from this site's own page.
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) && req.headers.get("origin") === "http://" + host;
};

export async function GET() {
  if (process.env.COMPLYOS_MOCK_DEMO !== "1") return new Response(null, { status: 404 });
  return Response.json({ running: Boolean(running.child), root: live().root, suggested: defaultFolder() }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req) {
  if (process.env.COMPLYOS_MOCK_DEMO !== "1") return new Response(null, { status: 404 });
  if (!local(req)) return new Response(null, { status: 403 });
  if (running.child) return Response.json({ error: "A scan is already running." }, { status: 409 });
  if (agentProblem()) return Response.json({ error: agentProblem() }, { status: 503 });
  const body = (req.headers.get("content-type") ?? "").startsWith("application/json") ? await req.json().catch(() => ({})) : {};
  let folder;
  if (body.folder !== undefined) {
    folder = checkFolder(body.folder);
    if (!folder) return Response.json({ error: "That is not a folder on this computer. Give its full path." }, { status: 422 });
  } else {
    const picked = await pick();
    if (!picked) return Response.json({ cancelled: true });
    folder = checkFolder(picked);
    if (!folder) return Response.json({ error: "Could not open that folder." }, { status: 422 });
  }
  startScan(folder, req.headers.get("host"));
  return Response.json({ folder: basename(folder), started: true });
}

export async function DELETE(req) {
  if (process.env.COMPLYOS_MOCK_DEMO !== "1") return new Response(null, { status: 404 });
  if (!local(req)) return new Response(null, { status: 403 });
  running.child?.kill();
  return Response.json({ ok: true });
}
