// One view per leaver: every system where a person HR marks as terminated still has,
// may have, or had access, with the removal state for each.
import { scopedQuery } from "./store.mjs";
import { episodes } from "./incidents.mjs";
import { latestLeaverReports } from "./leaver-access.mjs";
import { latestDeviceScans } from "./device-scans.mjs";
import { listRemovals } from "./access-removals.mjs";

const activeStates = new Set(["proposed", "approved", "leased", "executed"]);

export async function leaverOverview(organization) {
  const [{ rows: incidents }, reports, scans, removals] = await Promise.all([
    scopedQuery("assessment", organization, episodes, [organization]),
    latestLeaverReports(organization),
    latestDeviceScans(organization),
    listRemovals(organization),
  ]);
  const people = new Map();
  const person = (id) => {
    if (!people.has(id)) people.set(id, { employeeId: id, systems: [], laptops: [] });
    return people.get(id);
  };
  for (const i of incidents) {
    // PostgreSQL incidents come from the access review, which covers transfers too; keep
    // them all here so the database part of a leaver's case is complete.
    person(i.employee).systems.push({
      system: "postgres", source: i.source, account: i.account, resource: i.resource,
      decision: i.verified_at ? "NO_ACCESS" : "ACCESS_RETAINED",
      paths: i.verified_at ? [] : ["Can read " + i.resource.join(".")],
      observedAt: i.last_excess_at, verifiedAt: i.verified_at, review: i.opening_review,
    });
  }
  for (const r of reports) {
    for (const x of r.report.results) {
      if (x.decision === "NO_ACCESS" && !removals.some((m) => m.employee === x.employeeId && m.source === r.source)) continue;
      const latestRemoval = removals.find((m) => m.employee === x.employeeId && m.source === r.source);
      person(x.employeeId).systems.push({
        system: r.system, source: r.source, account: x.account ?? null, decision: x.decision,
        paths: x.paths ?? [], reason: x.reason ?? null, observedAt: r.report.observedAt,
        removal: latestRemoval ?? null,
        canPropose: x.decision === "ACCESS_RETAINED" && !(latestRemoval && activeStates.has(latestRemoval.state)),
      });
    }
  }
  for (const s of scans)
    if (s.owner && people.has(s.owner))
      person(s.owner).laptops.push({ device: s.device, observed: s.observed, withFindings: s.stats.with_findings ?? 0, totals: s.totals, partial: s.partial });
  return [...people.values()]
    .map((p) => {
      const open = p.systems.filter((s) => s.decision === "ACCESS_RETAINED").length;
      const unknown = p.systems.filter((s) => s.decision === "UNKNOWN").length;
      const pending = p.systems.filter((s) => s.removal && activeStates.has(s.removal.state)).length;
      const dataOnLaptop = p.laptops.some((l) => l.withFindings > 0);
      return { ...p, open, unknown, pending, dataOnLaptop, status: open ? "access open" : unknown ? "needs evidence" : "clear" };
    })
    .sort((a, b) => b.open - a.open || b.unknown - a.unknown || a.employeeId.localeCompare(b.employeeId));
}
