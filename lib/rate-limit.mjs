// Fixed-window rate limits. With a database (the default when DATABASE_URL is set) the windows
// are shared by every app replica through public.rate_hit(); the key is a hash of the rule and
// the client address, so addresses are never stored. If the database cannot be reached, each
// replica falls back to its own in-memory window rather than refusing or allowing everything.
// RATE_LIMIT_STORE=memory keeps the in-memory limiter only.
export const limits = [
  // [path prefix, methods, requests per window, window seconds]
  ["/api/ai", ["POST"], 20, 60],
  // Laptops behind one office NAT share an address: room for large fleets enrolling and reporting.
  ["/api/device/enroll", ["POST"], 600, 60],
  ["/api/device", ["POST"], 3000, 60],
  ["/api/assessments", ["POST"], 60, 60],
  ["/api/v1/", ["POST", "PUT", "PATCH", "DELETE"], 120, 60],
  ["/api/demo/laptop", ["POST"], 1200, 60],
  ["/api/demo/", ["POST"], 120, 60],
  ["/api/saml/", ["GET", "POST"], 60, 60],
  ["/scim/", ["GET", "POST", "PUT", "PATCH", "DELETE"], 600, 60],
];

export function ruleFor(pathname, method) {
  return limits.find(
    ([prefix, methods]) => pathname.startsWith(prefix) && methods.includes(method),
  );
}

import { createHash } from "node:crypto";

export function createLimiter(now = () => Date.now(), maxKeys = 10000) {
  const windows = new Map();
  return function check(key, limit, seconds) {
    const time = now();
    let entry = windows.get(key);
    if (!entry || time >= entry.reset) {
      if (windows.size >= maxKeys) {
        for (const [k, v] of windows) if (time >= v.reset) windows.delete(k);
        if (windows.size >= maxKeys) windows.delete(windows.keys().next().value);
      }
      entry = { count: 0, reset: time + seconds * 1000 };
      windows.set(key, entry);
    }
    entry.count += 1;
    return {
      allowed: entry.count <= limit,
      remaining: Math.max(0, limit - entry.count),
      retryAfter: Math.ceil((entry.reset - time) / 1000),
    };
  };
}

// The rightmost X-Forwarded-For entry is the one added by our own reverse proxy,
// so a client cannot choose its own key by sending a forged header.
export function clientKey(headers) {
  const forwarded = headers.get("x-forwarded-for");
  const ip = forwarded?.split(",").map((s) => s.trim()).filter(Boolean).pop();
  return ip || headers.get("x-real-ip") || "direct";
}

// hit(hashedKey, seconds) -> { hits, reset_at }: the shared counter (public.rate_hit).
export function createSharedLimiter(hit, { fallback = createLimiter(), now = () => Date.now(), onError = () => {} } = {}) {
  return async function check(key, limit, seconds) {
    const hashed = createHash("sha256").update(key).digest("hex");
    try {
      const { hits, reset_at } = await hit(hashed, seconds);
      return { allowed: hits <= limit, remaining: Math.max(0, limit - hits), retryAfter: Math.max(1, Math.ceil((new Date(reset_at) - now()) / 1000)), shared: true };
    } catch (error) {
      onError(error);
      return { ...fallback(key, limit, seconds), shared: false };
    }
  };
}
