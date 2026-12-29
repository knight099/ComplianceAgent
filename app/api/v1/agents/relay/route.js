// POST {engine, name, host, port, database, user, tls, activity} -> complyos-relay.tar.gz for a system inside
// the customer's network. Creates a relay credential bound to that one system (admins only).
import { requireOperator } from "../../../../../lib/auth.mjs";
import { readJson } from "../../../../../lib/read-json.mjs";
import { AdminError, connectSystem, isAdmin } from "../../../../../lib/admin.mjs";
import { relayPackage } from "../../../../../lib/relay-package.mjs";

export const dynamic = "force-dynamic";
const fail = (error, status = 400) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  if (!isAdmin(operator)) return fail("Relays need an individual account with the admin role", 403);
  const { value, error } = await readJson(req);
  if (error) return error;
  const v = value ?? {};
  if (!["postgres", "mysql", "sqlserver"].includes(v.engine)) return fail("Choose PostgreSQL, MySQL or SQL Server");
  for (const [k, rx, label] of [["host", /^[A-Za-z0-9.-]{1,253}$/, "Host"], ["database", /^[A-Za-z0-9_$.-]{1,128}$/, "Database name"], ["user", /^[^\s\0'"\\]{1,128}$/, "User"]])
    if (typeof v[k] !== "string" || !rx.test(v[k].trim())) return fail(label + " is not valid");
  if (v.port && !/^\d{2,5}$/.test(String(v.port))) return fail("Port is not valid");
  try {
    const conn = await connectSystem(operator, { system: v.engine, value: String(v.name ?? "").trim() });
    const server = (process.env.PUBLIC_URL || new URL(req.url).origin).replace(/\/$/, "");
    const tgz = await relayPackage({ server, token: conn.relayToken, engine: v.engine, source: conn.source,
      host: v.host.trim(), port: v.port ? String(v.port) : "", database: v.database.trim(), user: v.user.trim(), tls: v.tls === "any" ? "any" : "verify", activity: v.activity === "on" ? "on" : "off" });
    return new Response(tgz, { headers: {
      "Content-Type": "application/gzip", "Content-Disposition": `attachment; filename="complyos-relay-${conn.source.replace(/[^A-Za-z0-9_.-]/g, "-")}.tar.gz"`,
      "Cache-Control": "no-store",
    } });
  } catch (e) {
    if (e instanceof AdminError) return fail(e.message, e.status);
    throw e;
  }
}
