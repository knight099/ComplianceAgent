// Workday HR feed from a custom report published as a web service (Report-as-a-Service, JSON).
// The report should list every worker with their Employee ID, an active/terminated status and
// optionally a job profile; only those columns are kept. Authentication: an Integration System
// User (basic) or an OAuth bearer token, both as secret references on the relay.
import { defaultStatuses, httpsBase, listSetting, toFeed } from "./feed.mjs";

export async function collectWorkday(settings, send = fetch) {
  const url = httpsBase(settings.reportUrl, "Workday report");
  url.searchParams.set("format", "json");
  const headers = { Accept: "application/json" };
  if (settings.token) headers.Authorization = "Bearer " + settings.token;
  else if (settings.user && settings.password) headers.Authorization = "Basic " + Buffer.from(settings.user + ":" + settings.password).toString("base64");
  else throw Error("Configure WORKDAY_USER and WORKDAY_PASSWORD (Integration System User) or WORKDAY_TOKEN");
  const res = await send(url, { headers, redirect: "error", signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw Error("Workday returned HTTP " + res.status);
  const body = await res.json();
  if (!Array.isArray(body.Report_Entry)) throw Error("The Workday report did not return Report_Entry rows");
  const employees = toFeed(body.Report_Entry, {
    system: "Workday", idField: settings.idField ?? "Employee_ID", statusField: settings.statusField ?? "Worker_Status", roleField: settings.roleField ?? "Job_Profile",
    leaver: settings.leaver ?? defaultStatuses.leaver, active: settings.active ?? defaultStatuses.active,
  });
  return { hrObserved: new Date().toISOString(), hrSystem: "workday", employees };
}

export function workdaySettings(env = process.env) {
  return {
    reportUrl: env.WORKDAY_REPORT_URL, user: env.WORKDAY_USER, password: env.WORKDAY_PASSWORD, token: env.WORKDAY_TOKEN,
    idField: env.WORKDAY_ID_FIELD || undefined, statusField: env.WORKDAY_STATUS_FIELD || undefined, roleField: env.WORKDAY_ROLE_FIELD || undefined,
    leaver: listSetting(env.WORKDAY_LEAVER_STATUSES), active: listSetting(env.WORKDAY_ACTIVE_STATUSES),
  };
}
