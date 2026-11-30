import { NextResponse } from "next/server";
import { demoLink } from "./app/demo/enterprise/screens";

const demoRoutes = {
  "/operations": "operations",
  "/reports": "reports",
  "/demo": "policies",
};

export function proxy(request) {
  if (process.env.COMPLYOS_MOCK_DEMO !== "1") return NextResponse.next();
  const destination = request.nextUrl.clone();
  destination.host = request.headers.get("host") ?? destination.host;
  destination.pathname = demoLink(demoRoutes[destination.pathname]);
  return NextResponse.redirect(destination);
}

export const config = { matcher: ["/operations", "/reports", "/demo"] };
