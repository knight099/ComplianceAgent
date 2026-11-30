// One JSON object per line so log collectors (CloudWatch, Loki, Datadog) can parse it.
// Never pass credentials, tokens or personal data in fields.
export function log(level, message, fields = {}) {
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    message,
    service: "complyos-app",
    ...fields,
  });
  (level === "error" ? console.error : console.log)(line);
}
