// Zoho People (HR): employees and leavers, read-only, as the HR feed for every leaver check.
// Only the employee ID, employment status and designation are kept; names, emails, phone numbers
// and every other field in the Zoho record are dropped as each page arrives, so no personal data
// beyond the ID ever leaves the relay.
import { zohoAccessToken } from "../zoho/oauth.mjs";

export const defaults = {
  people: "https://people.zoho.com",
  form: "employee",
  idField: "EmployeeID",
  statusField: "Employeestatus",
  roleField: "Designation",
  // Employment statuses that mean the person has left. Matched case-insensitively.
  leaverStatuses: ["terminated", "resigned", "exit", "exited", "left", "inactive", "deceased", "absconded"],
  activeStatuses: ["active", "on notice", "probation", "confirmed"],
};

export function employment(raw, opt = defaults) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (opt.leaverStatuses.includes(s)) return "terminated";
  if (opt.activeStatuses.includes(s)) return "active";
  return "unknown";
}

function people(url) {
  const u = new URL(url);
  const local = ["127.0.0.1", "localhost"].includes(u.hostname);
  if (u.username || u.password || u.search || !(u.protocol === "https:" || (local && u.protocol === "http:")))
    throw Error("The Zoho People address must be https://people.zoho.<domain>");
  return u.href.replace(/\/$/, "");
}

const value = (v) => (v && typeof v === "object" && "value" in v ? v.value : v);

// settings: Zoho OAuth fields plus { people?, form?, idField?, statusField?, roleField?, leaverStatuses?, source? }
export async function collectZohoPeople(settings, send = fetch) {
  const opt = { ...defaults, ...Object.fromEntries(Object.entries(settings).filter(([k, v]) => k in defaults && v)) };
  const base = people(opt.people);
  if (!/^[A-Za-z0-9_]{1,64}$/.test(opt.form)) throw Error("Invalid Zoho People form name");
  const token = await zohoAccessToken(settings, send);
  const employees = [];
  const unknown = new Map();
  const limit = 200;
  for (let start = 1; start < 1e6; start += limit) {
    const u = new URL(`${base}/people/api/forms/${opt.form}/getRecords`);
    u.searchParams.set("sIndex", String(start));
    u.searchParams.set("limit", String(limit));
    const res = await send(u, { headers: { Authorization: "Zoho-oauthtoken " + token, Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw Error("Zoho People returned HTTP " + res.status);
    const body = await res.json();
    const r = body.response ?? {};
    // Zoho answers "no records" for a page past the end with an error code instead of an empty list.
    if (r.status !== 0 && /no record/i.test(JSON.stringify(r.errors ?? r.message ?? ""))) break;
    if (r.status !== 0) throw Error("Zoho People refused the request: " + String(r.message ?? r.errors?.message ?? "error").slice(0, 200));
    const records = (r.result ?? []).flatMap((entry) => Object.values(entry).flat());
    for (const rec of records) {
      const id = value(rec[opt.idField]);
      if (id === undefined || id === null || id === "") continue;
      const rawStatus = value(rec[opt.statusField]);
      const status = employment(rawStatus, opt);
      if (status === "unknown") unknown.set(String(rawStatus ?? ""), (unknown.get(String(rawStatus ?? "")) ?? 0) + 1);
      employees.push({ id: String(id), status, role: value(rec[opt.roleField]) ? String(value(rec[opt.roleField])) : null });
    }
    if (records.length < limit) break;
  }
  const ids = new Set();
  for (const e of employees) {
    if (ids.has(e.id)) throw Error("Zoho People returned employee ID " + e.id + " twice; check the ID field");
    ids.add(e.id);
  }
  // The leaver checks accept only active or terminated. A status that matches neither list stops the
  // run (a person silently dropped from the feed would hide a leaver).
  if (unknown.size)
    throw Error("Zoho People statuses not mapped: " + [...unknown].map(([s, n]) => `"${s}" (${n})`).join(", ") +
      ". Add them to ZOHO_PEOPLE_LEAVER_STATUSES or ZOHO_PEOPLE_ACTIVE_STATUSES");
  return {
    source: settings.source,
    hrObserved: new Date().toISOString(),
    hrSystem: "zoho-people",
    employees,
  };
}

export function zohoPeopleSettings(env = process.env) {
  const list = (v) => (v ? v.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean) : undefined);
  return {
    accessToken: env.ZOHO_ACCESS_TOKEN, refreshToken: env.ZOHO_REFRESH_TOKEN,
    clientId: env.ZOHO_CLIENT_ID, clientSecret: env.ZOHO_CLIENT_SECRET,
    accounts: env.ZOHO_ACCOUNTS_URL || "https://accounts.zoho.com",
    people: env.ZOHO_PEOPLE_URL, form: env.ZOHO_PEOPLE_FORM,
    idField: env.ZOHO_PEOPLE_ID_FIELD, statusField: env.ZOHO_PEOPLE_STATUS_FIELD, roleField: env.ZOHO_PEOPLE_ROLE_FIELD,
    leaverStatuses: list(env.ZOHO_PEOPLE_LEAVER_STATUSES), activeStatuses: list(env.ZOHO_PEOPLE_ACTIVE_STATUSES),
  };
}
