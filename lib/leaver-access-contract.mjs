// Shared report format for "does someone who left still have access to system X".
// Produced by the GitHub and AWS connectors on the relay, stored by the control plane.
export const format = "complyos.leaver-access/v1";
export const systems = ["github", "aws", "entra", "mysql", "sqlserver", "okta", "ad", "snowflake"];
const decisions = ["ACCESS_RETAINED", "NO_ACCESS", "UNKNOWN"];

const str = (v, max = 300) => typeof v === "string" && v.length > 0 && v.length <= max && !v.includes("\0");
const iso = (v) => typeof v === "string" && Number.isFinite(Date.parse(v));

export function validateLeaverReport(r) {
  const fail = (m) => {
    throw Error("Invalid leaver access report: " + m);
  };
  if (!r || typeof r !== "object" || Array.isArray(r)) fail("not an object");
  if (r.format !== format) fail("format");
  if (!systems.includes(r.system)) fail("system");
  if (!str(r.source, 200)) fail("source");
  if (!iso(r.observedAt)) fail("observedAt");
  if (r.hrObserved !== undefined && r.hrObserved !== null && !iso(r.hrObserved)) fail("hrObserved");
  if (!r.coverage || typeof r.coverage !== "object" || !Object.values(r.coverage).every((v) => typeof v === "boolean"))
    fail("coverage");
  if (!Array.isArray(r.errors) || r.errors.length > 50 || !r.errors.every((e) => str(e, 500))) fail("errors");
  if (!Array.isArray(r.results) || r.results.length > 100000) fail("results");
  for (const x of r.results) {
    if (!x || !str(x.employeeId, 200) || !decisions.includes(x.decision)) fail("result");
    if (x.account !== undefined && !str(x.account, 200)) fail("account");
    if (x.paths !== undefined && (!Array.isArray(x.paths) || x.paths.length > 200 || !x.paths.every((p) => str(p))))
      fail("paths");
    if (x.decision === "ACCESS_RETAINED" && !x.paths?.length) fail("retained access needs paths");
    if (x.reason !== undefined && !str(x.reason, 500)) fail("reason");
    if (x.notes !== undefined && (!Array.isArray(x.notes) || !x.notes.every((n) => str(n, 300)))) fail("notes");
  }
  return r;
}

export function summarize(results) {
  return {
    leavers: results.length,
    retained: results.filter((r) => r.decision === "ACCESS_RETAINED").length,
    unknown: results.filter((r) => r.decision === "UNKNOWN").length,
    noAccess: results.filter((r) => r.decision === "NO_ACCESS").length,
  };
}
