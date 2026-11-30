import { log } from "./lib/log.mjs";

// Next.js calls this for any unhandled error in a route, page or server action.
export async function onRequestError(error, request, context) {
  log("error", "unhandled request error", {
    requestId: request.headers?.["x-request-id"],
    method: request.method,
    path: request.path?.split("?")[0],
    route: context.routePath,
    error: error?.name,
    digest: error?.digest,
  });
}
