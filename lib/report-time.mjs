// Relay reports carry their own collection time. A report dated in the future would stay the
// "latest" until that date, hiding newer real reports and keeping freshness green, so uploads
// more than a few minutes ahead of the server clock are refused.
export const allowedSkewMs = 5 * 60 * 1000;

export function futureDated(report, now = Date.now()) {
  for (const field of ["observedAt", "hrObserved"]) {
    const v = report?.[field];
    if (typeof v === "string" && Date.parse(v) > now + allowedSkewMs) return field;
  }
  return null;
}

export function futureResponse(field) {
  return Response.json({ error: `${field} is in the future. Check the relay's clock.` }, { status: 400 });
}
