// AI on metadata only: POST {source, provider?, model?, key?} returns category suggestions for
// columns the name rules missed (from names and types) and a template / test data / real record
// triage of medium-confidence hits (from redacted context). No data values are involved.
import { requireOperator } from "../../../../../lib/auth.mjs";
import { readJson } from "../../../../../lib/read-json.mjs";
import { modelConnections } from "../../../../../lib/ai.mjs";
import { scopedQuery } from "../../../../../lib/store.mjs";
import { visible, visibleSources } from "../../../../../lib/teams.mjs";
import { environmentOf } from "../../../../../lib/environment.mjs";
import { mediumHits, suggestCategories, triageHits, unnamedColumns } from "../../../../../lib/agent/metadata-classifier.mjs";
import { recordAiActivity } from "../../../../../lib/ai-activity.mjs";

export const dynamic = "force-dynamic";
const reply = (data, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req) {
  const { value, error } = await readJson(req, 16384);
  if (error) return error;
  const { source, provider, model, key } = value ?? {};
  if (typeof source !== "string" || !source || source.length > 200) return reply({ error: "Choose a classified system" }, 400);
  const useModel = provider !== undefined;
  const operator = await requireOperator(req, { ai: useModel });
  if (operator instanceof Response) return operator;
  if (!visible(await visibleSources(operator), source)) return reply({ error: "That system belongs to another team" }, 403);
  let connection;
  if (useModel) {
    let available;
    try {
      available = modelConnections(operator.organization_id)[provider];
    } catch {
      return reply({ error: "Model configuration unavailable." }, 503);
    }
    if (!available?.models.includes(model) || (key !== undefined && (typeof key !== "string" || key.length > 8192)))
      return reply({ error: "Model not approved for this organization" }, 400);
    connection = { endpoint: available.endpoint, model, key };
  }
  const org = operator.organization_id;
  const { rows } = await scopedQuery("assessment", org,
    "SELECT report FROM data_classifications WHERE organization_id=$1 AND source=$2 ORDER BY observed_at DESC LIMIT 1", [org, source]);
  if (!rows.length) return reply({ error: "No classification for this system" }, 404);
  const report = rows[0].report;
  const started = Date.now();
  const [suggest, triage] = await Promise.all([
    suggestCategories(unnamedColumns(report), connection),
    triageHits(mediumHits(report, environmentOf), connection),
  ]);
  for (const [operation, r] of [["suggest_classification", suggest], ["triage_matches", triage]])
    await recordAiActivity(org, {
      actor: operator.name, operation, provider: connection ? provider : null, model: connection ? model : null, mode: r.mode,
      outcome: r.fallback ? "fallback: " + r.fallback : "ok", modelCalls: r.mode === "model" ? 1 : 0, masked: r.masked ?? 0,
      latencyMs: Date.now() - started, requestId: req.headers.get("x-request-id"),
    });
  return reply({ source, suggestions: suggest, triage, note: "Suggestions only. Nothing changes until a person acts on them." });
}
