import { NextResponse } from "next/server";
import { demoLink, presentationBase } from "./app/demo/enterprise/screens";
import { clientKey, createLimiter, createSharedLimiter, ruleFor } from "./lib/rate-limit.mjs";
import { log } from "./lib/log.mjs";

const demoRoutes = {
  "/operations": "operations",
  "/reports": "reports",
  "/demo": "policies",
  "/audit-plan": "policies",
  "/leavers": "fix",
  "/audit": "policies",
  "/admin": "overview",
};
const memory = createLimiter();
let limiter = null;
// Shared across replicas through PostgreSQL unless RATE_LIMIT_STORE=memory or there is no database.
async function rateLimiter() {
  if (limiter) return limiter;
  if (process.env.RATE_LIMIT_STORE === "memory" || !process.env.DATABASE_URL) return (limiter = async (...a) => memory(...a));
  const { database } = await import("./lib/store.mjs");
  let warned = 0;
  limiter = createSharedLimiter(
    async (key, seconds) => (await database().query("SELECT hits, reset_at FROM public.rate_hit($1, $2)", [key, seconds])).rows[0],
    { fallback: memory, onError: (e) => { if (Date.now() - warned > 60000) { warned = Date.now(); log("warn", "shared rate limit unavailable; using this replica's own window", { code: e.code ?? "error" }); } } },
  );
  return limiter;
}
const validId = /^[A-Za-z0-9._-]{8,128}$/;

export async function proxy(request) {
  const { pathname } = request.nextUrl;

  // Single sign-on: send people without a session to the identity provider.
  if (process.env.AUTH_MODE === "saml" && !pathname.startsWith("/api/") && !pathname.startsWith("/scim/") &&
      pathname !== "/signed-out" && !request.cookies.get("complyos_session")) {
    const login = request.nextUrl.clone();
    login.pathname = "/api/saml/login";
    login.search = "?return=" + encodeURIComponent(pathname + request.nextUrl.search);
    return NextResponse.redirect(login);
  }

  // Presentation: clean addresses (/audits, /audits/plan …) served by the guided workspace.
  if (process.env.COMPLYOS_MOCK_DEMO === "1" && (pathname === presentationBase || pathname.startsWith(presentationBase + "/"))) {
    const target = request.nextUrl.clone();
    target.pathname = "/demo/enterprise" + pathname.slice(presentationBase.length);
    return NextResponse.rewrite(target);
  }
  if (!pathname.startsWith("/api/") && !pathname.startsWith("/scim/") && !Object.hasOwn(demoRoutes, pathname)) return NextResponse.next();
  if (Object.hasOwn(demoRoutes, pathname)) {
    if (process.env.COMPLYOS_MOCK_DEMO !== "1") return NextResponse.next();
    const destination = request.nextUrl.clone();
    destination.pathname = demoLink(demoRoutes[pathname]);
    return NextResponse.redirect(destination);
  }

  // API requests: attach a request ID, apply rate limits and write an access log line.
  const incoming = request.headers.get("x-request-id");
  const requestId = incoming && validId.test(incoming) ? incoming : crypto.randomUUID();
  const rule = process.env.RATE_LIMIT_DISABLED === "1" ? null : ruleFor(pathname, request.method);
  if (rule) {
    const [prefix, , limit, seconds] = rule;
    const result = await (await rateLimiter())(prefix + "|" + clientKey(request.headers), limit, seconds);
    if (!result.allowed) {
      log("warn", "rate limited", { requestId, method: request.method, path: pathname });
      return NextResponse.json(
        { error: "Too many requests. Try again shortly." },
        {
          status: 429,
          headers: { "Retry-After": String(result.retryAfter), "X-Request-Id": requestId },
        },
      );
    }
  }
  if (pathname !== "/api/health")
    log("info", "request", { requestId, method: request.method, path: pathname });
  const headers = new Headers(request.headers);
  headers.set("x-request-id", requestId);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("X-Request-Id", requestId);
  return response;
}

export const config = { matcher: ["/((?!_next/|favicon).*)"] };
