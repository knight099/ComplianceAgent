// Live laptop scan for presentations. The agent on the presenter's own laptop
// (collectors/content_scan.py --live) posts what it is parsing, the dashboard polls it here.
// Only available in the mock demo, and nothing is written to disk: a restart clears it.
export const dynamic = "force-dynamic";

const maxEvents = 4000;
const state = (globalThis.__laptopLive ??= fresh());

function fresh() {
  return { run: 0, seq: 0, device: null, status: "waiting", started: null, updated: null, progress: null, events: [] };
}
const off = () => process.env.COMPLYOS_MOCK_DEMO !== "1";
const str = (v, n) => String(v ?? "").slice(0, n);
const count = (v) => (Number.isFinite(v) && v >= 0 ? Math.min(Math.floor(v), 1e9) : 0);
const counts = (o) =>
  Object.fromEntries(Object.entries(o && typeof o === "object" ? o : {}).slice(0, 40).map(([k, v]) => [str(k, 60), count(v)]));

// Keep only the facts the agent is allowed to send: names, types, categories and counts.
function clean(e) {
  if (e?.type === "start") return { type: "start" };
  if (e?.type === "done") return { type: "done", partial: Boolean(e.partial) };
  if (e?.type !== "file") return null;
  return {
    type: "file",
    file: str(e.file, 300),
    kind: str(e.kind, 20),
    status: ["clean", "findings", "duplicate", "not inspected"].includes(e.status) ? e.status : "clean",
    categories: counts(e.categories),
    reason: e.reason ? str(e.reason, 40) : undefined,
    environment: e.environment ? str(e.environment, 20) : undefined,
  };
}

function view(after) {
  return {
    run: state.run, seq: state.seq, device: state.device, status: state.status, started: state.started,
    updated: state.updated, progress: state.progress, events: state.events.filter((e) => e.seq > after),
  };
}

export async function GET(req) {
  if (off()) return new Response(null, { status: 404 });
  const after = count(Number(new URL(req.url).searchParams.get("after")));
  return Response.json(view(after), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req) {
  if (off()) return new Response(null, { status: 404 });
  const origin = req.headers.get("origin");
  // The agent sends no Origin header. A browser must be on this site.
  if (origin && origin !== new URL(req.url).origin && origin !== "http://" + req.headers.get("host"))
    return new Response(null, { status: 403 });
  const text = await req.text();
  if (text.length > 512 * 1024) return new Response(null, { status: 413 });
  let body;
  try { body = JSON.parse(text); } catch { return new Response(null, { status: 400 }); }
  if (body?.reset) {
    Object.assign(state, fresh(), { run: state.run + 1 });
    return Response.json({ ok: true });
  }
  const now = new Date().toISOString();
  for (const raw of Array.isArray(body?.events) ? body.events.slice(0, 200) : []) {
    const e = clean(raw);
    if (!e) continue;
    if (e.type === "start") Object.assign(state, fresh(), { run: state.run + 1, status: "scanning", started: now });
    if (e.type === "done") state.status = "done";
    if (state.status === "waiting") state.status = "scanning";
    state.events.push({ ...e, seq: ++state.seq, at: now });
  }
  if (state.events.length > maxEvents) state.events.splice(0, state.events.length - maxEvents);
  if (typeof body?.device === "string") state.device = str(body.device, 80);
  const p = body?.progress;
  if (p && typeof p === "object") state.progress = { stats: { ...counts(p.stats), not_inspected: undefined, by_kind: undefined }, totals: counts(p.totals) };
  state.updated = now;
  return Response.json({ ok: true, seq: state.seq });
}
