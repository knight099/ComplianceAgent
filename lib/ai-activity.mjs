import { randomUUID } from "node:crypto";
import { scopedQuery } from "./store.mjs";
import { log } from "./log.mjs";

// Records one AI operation. Failure to record never breaks the user's request,
// but is logged as an error so operators notice a gap in the audit trail.
export async function recordAiActivity(organization, entry) {
  const row = {
    actor: String(entry.actor ?? "unknown").slice(0, 200),
    operation: entry.operation,
    provider: entry.provider ?? null,
    model: entry.model ?? null,
    mode: entry.mode,
    outcome: String(entry.outcome ?? "").slice(0, 200),
    model_calls: entry.modelCalls ?? 0,
    attempts: entry.attempts ?? 0,
    latency_ms: Math.max(0, Math.round(entry.latencyMs ?? 0)),
    masked: entry.masked ?? 0,
    request_id: entry.requestId?.slice(0, 128) ?? null,
  };
  log("info", "ai activity", { organization, ...row });
  try {
    await scopedQuery(
      "assessment",
      organization,
      `INSERT INTO ai_activity(organization_id,id,actor,operation,provider,model,mode,outcome,model_calls,attempts,latency_ms,masked,request_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [organization, randomUUID(), row.actor, row.operation, row.provider, row.model, row.mode, row.outcome,
        row.model_calls, row.attempts, row.latency_ms, row.masked, row.request_id],
    );
  } catch (error) {
    log("error", "ai activity not recorded", { organization, operation: row.operation, error: error.code ?? error.name });
  }
}

export async function recentAiActivity(organization, limit = 100) {
  const { rows } = await scopedQuery(
    "assessment",
    organization,
    `SELECT actor,operation,provider,model,mode,outcome,model_calls,attempts,latency_ms,masked,request_id,recorded_at
     FROM ai_activity WHERE organization_id=$1 ORDER BY recorded_at DESC LIMIT $2`,
    [organization, Math.min(Math.max(1, limit), 500)],
  );
  return rows;
}
