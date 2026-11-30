import { setTimeout as delay } from "node:timers/promises";
import { sweep } from "../lib/collection-alerts.mjs";
import { database } from "../lib/store.mjs";
import { webhookConfig, deliverNext } from "../lib/alert-webhook.mjs";
import { runRetention } from "../lib/retention.mjs";
import { loadIntegrations } from "../lib/integrations.mjs";
import { runIntegrations } from "../lib/integration-sync.mjs";
const organization = process.env.COMPLYOS_MONITOR_ORGANIZATION ?? "installation";
const config = webhookConfig(
  process.env.ALERT_WEBHOOK_URL,
  process.env.ALERT_WEBHOOK_SECRET,
  organization,
);
const once = process.argv.includes("--once");
// SIEM and ticketing integrations. A configuration error is reported but does not stop alerting.
let integrations = [];
try {
  integrations = loadIntegrations();
  if (integrations.length) console.log(JSON.stringify({ message: "integrations enabled", organization, integrations: integrations.map((c) => c.id + ":" + c.type) }));
} catch (e) {
  console.error(JSON.stringify({ level: "error", message: "integrations disabled: " + e.message, organization }));
}
// Several monitors may run for failover; a session-level advisory lock lets exactly one work.
const lockClient = once ? null : await database().connect();
async function leader() {
  if (!lockClient) return true;
  const { rows } = await lockClient.query("SELECT pg_try_advisory_lock(hashtextextended('complyos-monitor:' || $1, 0)) AS ok", [organization]);
  return rows[0].ok;
}
let standingBy = false;
let lastRetention = 0;
try {
  do {
    if (!(await leader())) {
      if (!standingBy) console.log(JSON.stringify({ message: "another monitor is active; standing by", organization }));
      standingBy = true;
      await delay(15000);
      continue;
    }
    if (standingBy) console.log(JSON.stringify({ message: "monitor took over", organization }));
    standingBy = false;
    try {
      await sweep(config?.destination, organization);
      if (config)
        for (let i = 0; i < 10; i++) {
          if (!(await deliverNext(config))) break;
        }
    } catch (e) {
      if (once) throw e;
      console.error("Collection monitor sweep failed:", e.code || e.name);
    }
    if (integrations.length) {
      try {
        for (const r of await runIntegrations(organization, integrations))
          if (r.error) console.error(JSON.stringify({ level: "error", message: "integration delivery failed", organization, integration: r.id, error: r.error }));
          else if (r.sent) console.log(JSON.stringify({ message: "integration delivered", organization, integration: r.id, items: r.sent }));
      } catch (e) {
        if (once) throw e;
        console.error("Integration run failed:", e.code || e.name);
      }
    }
    // Apply the retention policy once a day (no policy configured means nothing is deleted).
    if (!once && Date.now() - lastRetention > 24 * 3600 * 1000) {
      try {
        const result = await runRetention(organization, "retention-schedule", false, "monitor");
        lastRetention = Date.now();
        const purged = result.reduce((n, r) => n + r.purged, 0);
        if (purged) console.log(JSON.stringify({ message: "retention applied", organization, purged, held: result.reduce((n, r) => n + r.held, 0) }));
      } catch (e) {
        console.error("Retention run failed:", e.code || e.name);
      }
    }
    if (!once) await delay(60000);
  } while (!once);
} finally {
  lockClient?.release();
  await database().end();
}
