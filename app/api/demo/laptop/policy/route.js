// Presentation only: the policy the live laptop scan is audited against, and whose laptop it is.
// The uploaded document is read with the endpoint agent's own readers (any file type), turned into
// rules that quote the policy, and kept in memory; a restart clears it.
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePolicy, people } from "../../../../../lib/demo-laptop-policy.mjs";

export const dynamic = "force-dynamic";
const state = (globalThis.__laptopPolicy ??= { policy: null, person: "sam" });
const samplePath = "demo_policy/Northstar Data Handling Policy.docx";
const off = () => process.env.COMPLYOS_MOCK_DEMO !== "1";
const view = () => ({ policy: state.policy, person: state.person, people });

function textOf(bytes, name) {
  const dir = mkdtempSync(join(tmpdir(), "complyos-policy-"));
  const file = join(dir, "upload");
  writeFileSync(file, bytes, { mode: 0o600 });
  return new Promise((resolve) =>
    execFile("python3", ["collectors/extract_text.py", file, name], { cwd: process.cwd(), timeout: 60000, maxBuffer: 8 << 20 },
      (err, out, errOut) => { rmSync(dir, { recursive: true, force: true }); resolve(err ? { error: String(errOut || "unreadable").trim() } : { text: out }); }),
  );
}

export async function GET() {
  if (off()) return new Response(null, { status: 404 });
  return Response.json(view(), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req) {
  if (off()) return new Response(null, { status: 404 });
  const host = req.headers.get("host") ?? "";
  if (req.headers.get("origin") !== "http://" + host && req.headers.get("origin") !== new URL(req.url).origin)
    return new Response(null, { status: 403 });
  const type = req.headers.get("content-type") ?? "";
  if (type.startsWith("application/json")) {
    const body = await req.json().catch(() => ({}));
    if (body.person) {
      if (!people.some((p) => p.id === body.person)) return new Response(null, { status: 400 });
      state.person = body.person;
    }
    if (body.clear) state.policy = null;
    if (body.sample) {
      const read = await textOf(readFileSync(samplePath), "Northstar Data Handling Policy.docx");
      if (read.error) return Response.json({ error: read.error }, { status: 422 });
      state.policy = parsePolicy("Northstar Data Handling Policy.docx", read.text);
    }
    return Response.json(view());
  }
  const name = decodeURIComponent(req.headers.get("x-file-name") ?? "policy").slice(0, 200);
  const bytes = Buffer.from(await req.arrayBuffer());
  if (!bytes.length) return new Response(null, { status: 400 });
  if (bytes.length > 10 * 1024 * 1024) return new Response(null, { status: 413 });
  const read = await textOf(bytes, name);
  if (read.error) return Response.json({ error: "Could not read " + name + ": " + read.error }, { status: 422 });
  const policy = parsePolicy(name, read.text);
  if (!policy.rules.length) return Response.json({ error: "No data-handling rules found in " + name + "." }, { status: 422 });
  state.policy = policy;
  return Response.json(view());
}
