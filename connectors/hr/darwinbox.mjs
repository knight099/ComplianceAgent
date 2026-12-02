// Darwinbox HR feed from the employee master API. Darwinbox issues an API key, a dataset key and
// basic-auth credentials per customer; the URL and field names differ between tenants, so they are
// settings (confirm them with the customer's Darwinbox API documentation). Only employee ID,
// status and designation are kept.
import { defaultStatuses, httpsBase, listSetting, toFeed } from "./feed.mjs";

export async function collectDarwinbox(settings, send = fetch) {
  const url = httpsBase(settings.url, "Darwinbox API");
  if (!settings.apiKey || !settings.datasetKey) throw Error("Configure DARWINBOX_API_KEY and DARWINBOX_DATASET_KEY");
  const headers = { "Content-Type": "application/json", Accept: "application/json" };
  if (settings.user && settings.password) headers.Authorization = "Basic " + Buffer.from(settings.user + ":" + settings.password).toString("base64");
  const res = await send(url, { method: "POST", headers, body: JSON.stringify({ api_key: settings.apiKey, datasetKey: settings.datasetKey }), redirect: "error", signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw Error("Darwinbox returned HTTP " + res.status);
  const body = await res.json();
  const records = body[settings.listField ?? "employee_data"];
  if (String(body.status) !== "1" || !Array.isArray(records)) throw Error("Darwinbox refused the request: " + String(body.message ?? body.error ?? "no employee list").slice(0, 200));
  const employees = toFeed(records, {
    system: "Darwinbox", idField: settings.idField ?? "employee_id", statusField: settings.statusField ?? "employee_status", roleField: settings.roleField ?? "designation",
    leaver: settings.leaver ?? defaultStatuses.leaver, active: settings.active ?? defaultStatuses.active,
  });
  return { hrObserved: new Date().toISOString(), hrSystem: "darwinbox", employees };
}

export function darwinboxSettings(env = process.env) {
  return {
    url: env.DARWINBOX_URL, apiKey: env.DARWINBOX_API_KEY, datasetKey: env.DARWINBOX_DATASET_KEY, user: env.DARWINBOX_USER, password: env.DARWINBOX_PASSWORD,
    listField: env.DARWINBOX_LIST_FIELD || undefined, idField: env.DARWINBOX_ID_FIELD || undefined, statusField: env.DARWINBOX_STATUS_FIELD || undefined,
    roleField: env.DARWINBOX_ROLE_FIELD || undefined, leaver: listSetting(env.DARWINBOX_LEAVER_STATUSES), active: listSetting(env.DARWINBOX_ACTIVE_STATUSES),
  };
}
