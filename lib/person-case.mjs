// Everything about one person for the cross-system investigator, filtered to the systems the
// operator may see (teams).
import { leaverOverview } from "./leavers.mjs";
import { timeline } from "./access-history.mjs";
import { classificationOverview } from "./data-classification.mjs";
import { visible } from "./teams.mjs";

export async function loadPersonCase(org, employee, mine = null) {
  if (typeof employee !== "string" || !employee || employee.length > 200) return null;
  const [people, history, classes] = await Promise.all([leaverOverview(org), timeline(org, employee), classificationOverview(org)]);
  const found = people.find((p) => p.employeeId === employee) ?? null;
  const person = found ? { ...found, systems: found.systems.filter((s) => visible(mine, s.source)) } : null;
  const intervals = history.intervals.filter((i) => visible(mine, i.source));
  const events = history.events.filter((e) => visible(mine, e.source));
  if (!person && !intervals.length && !events.length) return null;
  // Databases the person can still read, and what sensitive data they hold.
  const readable = new Set((person?.systems ?? []).filter((s) => s.decision === "ACCESS_RETAINED" && ["postgres", "mysql", "sqlserver", "snowflake"].includes(s.system)).map((s) => s.source));
  const exposure = classes.filter((c) => readable.has(c.source)).map((c) => ({
    source: c.source,
    tables: c.entries.filter((e) => ["restricted", "personal", "financial"].includes(e.level) && e.environment === "production")
      .map((e) => ({ location: e.location, level: e.level, categories: e.categories })),
  }));
  return { employee, person, history: { intervals, events }, exposure };
}
