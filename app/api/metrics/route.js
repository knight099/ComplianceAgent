import { timingSafeEqual, createHash } from "node:crypto";
import { renderMetrics } from "../../../lib/metrics.mjs";

export const dynamic = "force-dynamic";
const digest = (s) => createHash("sha256").update(s).digest();

// Prometheus scrape endpoint. Enabled only when METRICS_TOKEN is set; scrapers send it as a bearer token.
export async function GET(req) {
  const token = process.env.METRICS_TOKEN;
  if (!token) return new Response(null, { status: 404 });
  if (!timingSafeEqual(digest("Bearer " + token), digest(req.headers.get("authorization") ?? "")))
    return new Response(null, { status: 401 });
  return new Response(await renderMetrics(), { headers: { "Content-Type": "text/plain; version=0.0.4", "Cache-Control": "no-store" } });
}
