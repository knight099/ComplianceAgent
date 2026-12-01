// Next.js calls register() once per server process. Tracing starts only when an OTLP endpoint is configured.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build" && process.env.COMPLYOS_MOCK_DEMO !== "1" && process.env.COMPLYOS_COLLECTOR !== "0") {
    const { startManagedCollector } = await import("./lib/managed-collector.mjs");
    startManagedCollector();
  }
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    const { startTracing } = await import("./lib/otel.mjs");
    startTracing();
  }
}
