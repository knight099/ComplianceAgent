// Turns HR system records into the HR feed every leaver check reads: employee ID, employment
// status (active / terminated) and role only. Every other field (names, emails, phone numbers,
// addresses, salaries) is dropped as records arrive. A status in neither list stops the run, so a
// leaver is never silently dropped.
export const defaultStatuses = {
  leaver: ["terminated", "resigned", "exit", "exited", "left", "inactive", "deceased", "absconded", "separated", "retired", "0", "false", "no"],
  active: ["active", "on notice", "notice period", "probation", "confirmed", "on leave", "leave of absence", "1", "true", "yes"],
};

const pick = (record, path) => String(path).split(".").reduce((o, k) => (o == null ? o : o[k]), record);
const plain = (v) => (v && typeof v === "object" && "value" in v ? v.value : v && typeof v === "object" && "descriptor" in v ? v.descriptor : v);

export function toFeed(records, { idField, statusField, roleField, leaver = defaultStatuses.leaver, active = defaultStatuses.active, system }) {
  const employees = [];
  const unknown = new Map();
  const ids = new Set();
  for (const rec of records) {
    const id = plain(pick(rec, idField));
    if (id === undefined || id === null || id === "") continue;
    const raw = String(plain(pick(rec, statusField)) ?? "").trim().toLowerCase();
    const status = leaver.includes(raw) ? "terminated" : active.includes(raw) ? "active" : null;
    if (!status) {
      unknown.set(raw, (unknown.get(raw) ?? 0) + 1);
      continue;
    }
    if (ids.has(String(id))) throw Error(`${system} returned employee ID ${id} twice; check the ID field`);
    ids.add(String(id));
    const role = roleField ? plain(pick(rec, roleField)) : null;
    employees.push({ id: String(id), status, role: role ? String(role) : null });
  }
  if (unknown.size)
    throw Error(`${system} statuses not mapped: ${[...unknown].map(([s, n]) => `"${s}" (${n})`).join(", ")}. Add them to the leaver or active status lists`);
  return employees;
}

export const listSetting = (v) => (v ? v.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean) : undefined);

export function httpsBase(url, what) {
  const u = new URL(url);
  const local = ["127.0.0.1", "localhost"].includes(u.hostname);
  if (u.username || u.password || !(u.protocol === "https:" || (local && u.protocol === "http:"))) throw Error(`The ${what} address must use https and carry no credentials`);
  return u;
}
