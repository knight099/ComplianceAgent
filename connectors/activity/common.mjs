// Shared pieces of the activity checks: the report format, paging and limits.
export const format = "complyos.activity/v1";
export const LIMITS = { signIns: 2000, downloads: 5000, reads: 2000, policies: 200 };

// Pages through a Microsoft-style JSON API (value + @odata.nextLink), staying on one origin and path.
export async function* pages(first, token, send, { max = 200 } = {}) {
  let url = new URL(first);
  const origin = url.origin, path = url.pathname;
  const seen = new Set();
  for (let i = 0; url && i < max; i++) {
    if (url.origin !== origin || url.pathname !== path || seen.has(url.href)) throw Error("Invalid continuation link");
    seen.add(url.href);
    const res = await send(url, { headers: { Authorization: "Bearer " + token, Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(60000) });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      const code = body?.error?.code ?? "";
      throw Object.assign(Error(`HTTP ${res.status}${code ? " " + code : ""} for ${path}`), { status: res.status, code });
    }
    const body = await res.json();
    yield* Array.isArray(body.value) ? body.value : [];
    url = body["@odata.nextLink"] ? new URL(body["@odata.nextLink"]) : null;
  }
}

export const windowOf = (hours, now = Date.now()) => ({ from: new Date(now - hours * 3600e3).toISOString(), to: new Date(now).toISOString() });
