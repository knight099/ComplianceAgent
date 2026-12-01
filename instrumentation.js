// Next.js calls register() once per server process. Tracing starts only when an OTLP endpoint is configured.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    const { startTracing } = await import("./lib/otel.mjs");
    startTracing();
  }
}
