// node --import ./lib/otel-register.mjs relay/… (relays, executors, the monitor): starts tracing
// only when OTEL_EXPORTER_OTLP_ENDPOINT is set; otherwise loads nothing.
if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
  const { startTracing } = await import("./otel.mjs");
  startTracing();
}
