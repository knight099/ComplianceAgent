// Fixed-window rate limiter kept in process memory. One app instance per installation
// today; a shared store is needed before running several app replicas.
export const limits = [
  // [path prefix, methods, requests per window, window seconds]
  ["/api/ai", ["POST"], 20, 60],
  ["/api/device", ["POST"], 120, 60],
  ["/api/assessments", ["POST"], 60, 60],
  ["/api/v1/", ["POST", "PUT", "PATCH", "DELETE"], 120, 60],
  ["/api/demo/", ["POST"], 120, 60],
  ["/api/saml/", ["GET", "POST"], 60, 60],
  ["/scim/", ["GET", "POST", "PUT", "PATCH", "DELETE"], 600, 60],
];

export function ruleFor(pathname, method) {
  return limits.find(
    ([prefix, methods]) => pathname.startsWith(prefix) && methods.includes(method),
  );
}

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
