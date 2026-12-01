import { setTimeout as delay } from "node:timers/promises";
import { sweep } from "../lib/collection-alerts.mjs";
import { database } from "../lib/store.mjs";
import { webhookConfig, deliverNext } from "../lib/alert-webhook.mjs";
import { runRetention } from "../lib/retention.mjs";
import { loadIntegrations } from "../lib/integrations.mjs";
import { runIntegrations } from "../lib/integration-sync.mjs";

// "all" (the default) serves every organization on the installation; a single organization ID
// limits this monitor to that organization.
const setting = process.env.COMPLYOS_MONITOR_ORGANIZATION || "all";
const once = process.argv.includes("--once");
const log = (level, message, extra) => (level === "error" ? console.error : console.log)(JSON.stringify({ ...(level === "error" ? { level } : {}), message, ...extra }));

// SIEM and ticketing integrations. A configuration error is reported but does not stop alerting.
let integrations = [];
try {
  integrations = loadIntegrations();
  if (integrations.length) log("info", "integrations enabled", { integrations: integrations.map((c) => c.id + ":" + c.type) });
} catch (e) {
  log("error", "integrations disabled: " + e.message, {});
}

async function organizations() {
  if (setting !== "all") return [setting];
  const { rows } = await database().query("SELECT * FROM public.monitored_organizations() AS id");
  return rows.map((r) => r.id);
}

// Several monitors may run for failover; a session-level advisory lock lets exactly one work.
const lockClient = once ? null : await database().connect();
async function leader() {
  if (!lockClient) return true;
  const { rows } = await lockClient.query("SELECT pg_try_advisory_lock(hashtextextended('complyos-monitor:' || $1, 0)) AS ok", [setting]);
  return rows[0].ok;
}

async function serve(organization, retentionDue) {
  const config = webhookConfig(process.env.ALERT_WEBHOOK_URL, process.env.ALERT_WEBHOOK_SECRET, organization);
  try {
    await sweep(config?.destination, organization);
    if (config)
      for (let i = 0; i < 10; i++) {
        if (!(await deliverNext(config))) break;
      }
  } catch (e) {
    if (once) throw e;
    log("error", "collection monitor sweep failed", { organization, error: e.code || e.name });
  }
  const mine = integrations.filter((c) => !c.organizations || c.organizations.includes(organization));
  if (mine.length) {
    try {
      for (const r of await runIntegrations(organization, mine))
        if (r.error) log("error", "integration delivery failed", { organization, integration: r.id, error: r.error });
        else if (r.sent) log("info", "integration delivered", { organization, integration: r.id, items: r.sent });
    } catch (e) {
      if (once) throw e;
      log("error", "integration run failed", { organization, error: e.code || e.name });
    }
  }
  // Apply the retention policy once a day (no policy configured means nothing is deleted).
  if (retentionDue) {
    try {
      const result = await runRetention(organization, "retention-schedule", false, "monitor");
      const purged = result.reduce((n, r) => n + r.purged, 0);
      if (purged) log("info", "retention applied", { organization, purged, held: result.reduce((n, r) => n + r.held, 0) });
    } catch (e) {
      log("error", "retention run failed", { organization, error: e.code || e.name });
    }
  }
}

let standingBy = false;
let lastRetention = 0;
try {
  do {
    if (!(await leader())) {
      if (!standingBy) log("info", "another monitor is active; standing by", { organization: setting });
      standingBy = true;
      await delay(15000);
      continue;
    }
    if (standingBy) log("info", "monitor took over", { organization: setting });
    standingBy = false;
    const retentionDue = !once && Date.now() - lastRetention > 24 * 3600 * 1000;
    let orgs = [];
    try {
      orgs = await organizations();
    } catch (e) {
      if (once) throw e;
      log("error", "could not list organizations", { error: e.code || e.name });
    }
    for (const organization of orgs) await serve(organization, retentionDue);
    if (retentionDue && orgs.length) lastRetention = Date.now();
    if (!once) await delay(60000);
  } while (!once);
} finally {
  lockClient?.release();
  await database().end();
}
