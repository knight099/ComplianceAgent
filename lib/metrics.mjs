// Prometheus metrics for the app: process health, database health and installation-wide
// workflow counts (no organization names or IDs).
import { monitorEventLoopDelay } from "node:perf_hooks";
import { database } from "./store.mjs";

const started = Date.now();
const loop = monitorEventLoopDelay({ resolution: 20 });
loop.enable();

const line = (name, value, labels = {}) => {
  const l = Object.entries(labels).map(([k, v]) => `${k}="${String(v).replace(/["\\\n]/g, "_")}"`).join(",");
  return `${name}${l ? "{" + l + "}" : ""} ${Number.isFinite(value) ? value : 0}`;
};
const help = (name, type, text) => [`# HELP ${name} ${text}`, `# TYPE ${name} ${type}`];

export async function renderMetrics() {
  const out = [];
  const mem = process.memoryUsage();
  out.push(...help("complyos_up", "gauge", "The app process is running."), line("complyos_up", 1));
  out.push(...help("complyos_process_uptime_seconds", "gauge", "Seconds since the process started."), line("complyos_process_uptime_seconds", (Date.now() - started) / 1000));
  out.push(...help("complyos_process_resident_memory_bytes", "gauge", "Resident memory."), line("complyos_process_resident_memory_bytes", mem.rss));
  out.push(...help("complyos_eventloop_lag_p99_seconds", "gauge", "99th percentile event loop delay."), line("complyos_eventloop_lag_p99_seconds", loop.percentile(99) / 1e9));
  const pool = database();
  out.push(...help("complyos_db_pool_connections", "gauge", "Database pool connections by state."),
    line("complyos_db_pool_connections", pool.totalCount, { state: "total" }),
    line("complyos_db_pool_connections", pool.idleCount, { state: "idle" }),
    line("complyos_db_pool_connections", pool.waitingCount, { state: "waiting" }));
  const t0 = process.hrtime.bigint();
  let up = 0;
  let rows = [];
  try {
    ({ rows } = await pool.query("SELECT * FROM public.metrics_snapshot()"));
    up = 1;
  } catch {
    up = 0;
  }
  out.push(...help("complyos_db_up", "gauge", "The database answered the metrics query."), line("complyos_db_up", up));
  out.push(...help("complyos_db_query_seconds", "gauge", "Time taken by the metrics query."), line("complyos_db_query_seconds", Number(process.hrtime.bigint() - t0) / 1e9));
  const groups = {};
  for (const r of rows) (groups[r.metric] ??= []).push(r);
  const texts = {
    removals: ["gauge", "Access removals by state."],
    removals_approval_expiring_1h: ["gauge", "Approved removals whose approval expires within an hour."],
    removals_attempts_abandoned_24h: ["gauge", "Execution attempts abandoned in the last 24 hours (executor crashed or lost contact)."],
    grant_verification_overdue: ["gauge", "PostgreSQL removals awaiting an overdue independent verification."],
    collection_alerts_open: ["gauge", "Open collection-health alerts."],
    sources_reporting_24h: ["gauge", "Sources that reported in the last 24 hours."],
    ledger_entries: ["gauge", "Entries in the evidence vault."],
    ledger_last_checkpoint_age_seconds: ["gauge", "Seconds since the evidence vault was last sealed (-1 if never)."],
    sessions_active: ["gauge", "Active single sign-on sessions."],
    relays_active: ["gauge", "Active relay identities."],
    organizations: ["gauge", "Organizations on this installation."],
    integrations_failing: ["gauge", "SIEM and ticketing integrations whose last delivery failed, by type."],
    integration_backlog_seconds: ["gauge", "Seconds since the oldest successful SIEM or ticketing sync, by type (-1 if never)."],
  };
  for (const [metric, [type, text]] of Object.entries(texts)) {
    const name = "complyos_" + metric;
    out.push(...help(name, type, text));
    const values = groups[metric] ?? [];
    if (metric === "removals") {
      for (const state of ["proposed", "approved", "leased", "executed", "verified", "failed", "reopened", "expired", "rejected"])
        out.push(line(name, values.find((v) => v.label === state)?.value ?? 0, { state }));
    } else if (metric.startsWith("integration")) {
      for (const v of values) out.push(line(name, v.value, { kind: v.label }));
    } else out.push(line(name, values[0]?.value ?? 0));
  }
  return out.join("\n") + "\n";
}
