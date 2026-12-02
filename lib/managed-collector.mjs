// Runs due direct connections inside the application process. One advisory lock per connection
// keeps several application replicas from running the same connection twice.
import { database } from "./store.mjs";
import { vaultConfigured } from "./credential-vault.mjs";
import { runConnection } from "./managed-connections.mjs";
import { log } from "./log.mjs";

let timer;
export async function runDue() {
  const { rows } = await database().query("SELECT organization_id, id FROM public.due_managed_connections()");
  for (const due of rows) {
    const client = await database().connect();
    try {
      const { rows: [lock] } = await client.query("SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok", ["managed:" + due.id]);
      if (!lock.ok) continue;
      try {
        // Another replica may have run it between our list and our lock: run only if still due.
        const { rows: [still] } = await client.query(
          "SELECT EXISTS (SELECT 1 FROM public.due_managed_connections() d WHERE d.id = $1) AS due", [due.id]);
        if (!still.due) continue;
        const r = await runConnection(due.organization_id, due.id);
        log(r.ok ? "info" : "warn", "direct connection " + (r.ok ? "collected" : "failed"), { connection: due.id, ...(r.ok ? {} : { error: r.error }) });
      } finally {
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", ["managed:" + due.id]);
      }
    } finally {
      client.release();
    }
  }
}

export function startManagedCollector() {
  if (timer || !vaultConfigured() || !process.env.DATABASE_URL) return;
  let busy = false;
  timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await runDue();
    } catch (e) {
      log("warn", "direct connection scheduler error", { error: e.code || e.name });
    } finally {
      busy = false;
    }
  }, 60000);
  timer.unref();
}
