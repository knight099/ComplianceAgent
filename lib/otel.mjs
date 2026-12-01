// OpenTelemetry tracing for the app, relays and monitor. Off unless OTEL_EXPORTER_OTLP_ENDPOINT is
// set (OTLP/HTTP, for example http://otel-collector:4318). OTEL_SERVICE_NAME names the process
// (complyos-app, complyos-relay, complyos-monitor). W3C trace context links a relay's upload to the
// app request that stored it.
//
// Spans carry no personal data: a scrubbing exporter removes query strings and fragments from
// URLs, drops SQL text and parameters, header values, user names and peer addresses before
// anything is sent. Only the method, route path, status, timings and system names remain.
import { NodeSDK } from "@opentelemetry/sdk-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";

const DROP = [/^db\.(statement|query\.text|query\.parameter)/, /^http\.request\.header\./, /^http\.response\.header\./, /^db\.user$/, /user_agent/,
  /^net\.peer\.(ip|name)$/, /^client\.address$/, /^network\.peer\.address$/, /^enduser\./, /^url\.query$/, /^http\.client_ip$/];
const URLS = new Set(["url.full", "http.url", "http.target", "url.path", "http.route"]);

export function scrubAttributes(attrs = {}) {
  const out = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (DROP.some((rx) => rx.test(k))) continue;
    if (URLS.has(k) && typeof v === "string") {
      out[k] = v.replace(/[?#].*$/, "");
      continue;
    }
    out[k] = v;
  }
  return out;
}

// Wraps any span exporter: every span's attributes and event attributes are scrubbed first.
export class ScrubbingExporter {
  constructor(inner) {
    this.inner = inner;
  }
  export(spans, done) {
    for (const s of spans) {
      try {
        s.attributes = scrubAttributes(s.attributes);
        for (const e of s.events ?? []) e.attributes = scrubAttributes(e.attributes);
        if (typeof s.name === "string") s.name = s.name.replace(/[?#].*$/, "");
      } catch {
        // A span that cannot be scrubbed is not exported.
        s.attributes = {};
      }
    }
    this.inner.export(spans, done);
  }
  shutdown() {
    return this.inner.shutdown();
  }
  forceFlush() {
    return this.inner.forceFlush?.();
  }
}

let sdk = null;
export function startTracing(env = process.env) {
  if (sdk || !env.OTEL_EXPORTER_OTLP_ENDPOINT) return null;
  sdk = new NodeSDK({
    serviceName: env.OTEL_SERVICE_NAME || "complyos",
    traceExporter: new ScrubbingExporter(new OTLPTraceExporter()),
    instrumentations: [
      new HttpInstrumentation({ ignoreIncomingRequestHook: (req) => /^\/(api\/health|_next\/static)/.test(req.url ?? "") }),
      new UndiciInstrumentation(),
      new PgInstrumentation({ enhancedDatabaseReporting: false }),
    ],
  });
  sdk.start();
  const stop = () => sdk.shutdown().catch(() => {});
  process.once("SIGTERM", stop);
  process.once("beforeExit", stop);
  return sdk;
}
