import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cookies } from "next/headers";
import {
  changeDemo,
  demoView,
  freshDemo,
} from "../../../../lib/demo-workspace.mjs";

export const runtime = "nodejs";
const cookieName = "complyos_demo_session";
function openDatabase() {
  const dir =
    process.env.COMPLYOS_MOCK_DB_DIR ||
    join(tmpdir(), "complyos-mock-" + (process.getuid?.() ?? "local"));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, "demo.sqlite"), { timeout: 3000 });
  db.exec(
    "CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, body TEXT NOT NULL)",
  );
  return db;
}

async function workspace(command) {
  const jar = await cookies();
  const existing = jar.get(cookieName)?.value;
  const db = openDatabase();
  try {
    db.exec("BEGIN IMMEDIATE");
    let id = existing;
    const row =
      id && db.prepare("SELECT body FROM sessions WHERE id = ?").get(id);
    const saved = row ? JSON.parse(row.body) : null;
    const seed =
      !saved || (!command && saved.revision === 0 && !saved.analysis);
    const state = seed ? freshDemo() : saved;
    if (command && (!row || command.revision !== state.revision)) {
      return Response.json(
        { error: "This audit changed in another window. Reload and try again." },
        { status: 409 },
      );
    }
    const next = command ? changeDemo(state, command) : state;
    if (!next)
      return Response.json(
        { error: "That action is unavailable at this stage." },
        { status: 422 },
      );
    if (command) next.revision = state.revision + 1;
    if (!row) id = randomUUID();
    if (seed || command)
      db.prepare("INSERT OR REPLACE INTO sessions VALUES (?, ?)").run(
        id,
        JSON.stringify(next),
      );
    db.exec("COMMIT");
    if (!row)
      jar.set(cookieName, id, {
        httpOnly: true,
        sameSite: "strict",
        path: "/",
      });
    return Response.json(demoView(next), {
      headers: { "Cache-Control": "no-store" },
    });
  } finally {
    db.close();
  }
}

export async function GET() {
  if (process.env.COMPLYOS_MOCK_DEMO !== "1")
    return new Response(null, { status: 404 });
  return workspace();
}

export async function POST(req) {
  if (process.env.COMPLYOS_MOCK_DEMO !== "1")
    return new Response(null, { status: 404 });
  const origin = new URL(req.url);
  origin.host = req.headers.get("host") ?? origin.host;
  if (req.headers.get("origin") !== origin.origin)
    return new Response(null, { status: 403 });
  const reader = req.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });
  const chunks = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 4 * 1024 * 1024) {
      await reader.cancel();
      return new Response(null, { status: 413 });
    }
    chunks.push(value);
  }
  let command;
  try {
    command = JSON.parse(Buffer.concat(chunks));
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!command?.action) return new Response(null, { status: 400 });
  return workspace(command);
}
