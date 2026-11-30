import { setTimeout as delay } from "node:timers/promises";
import { sweep } from "../lib/collection-alerts.mjs";
import { database } from "../lib/store.mjs";
import { webhookConfig, deliverNext } from "../lib/alert-webhook.mjs";
import { runRetention } from "../lib/retention.mjs";
const organization = process.env.COMPLYOS_MONITOR_ORGANIZATION ?? "installation";
const config = webhookConfig(
  process.env.ALERT_WEBHOOK_URL,
  process.env.ALERT_WEBHOOK_SECRET,
  organization,
);
const once = process.argv.includes("--once");
let lastRetention = 0;
try {
  do {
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
  await database().end();
}
