import { database } from "../../../lib/store.mjs";

export const dynamic = "force-dynamic";

// Unauthenticated health probe for load balancers and container orchestrators.
// Reports only up/down state, never configuration or error details.
export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  if (process.env.COMPLYOS_MOCK_DEMO === "1" && !process.env.DATABASE_URL)
    return Response.json({ status: "ok", database: "not-used" }, { headers });
  try {
    await database().query("SELECT 1");
    return Response.json({ status: "ok", database: "ok" }, { headers });
  } catch {
    return Response.json(
      { status: "unavailable", database: "unreachable" },
      { status: 503, headers },
    );
  }
}
