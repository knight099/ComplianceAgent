import { readFile } from "node:fs/promises";
import { parse } from "csv-parse/sync";

// input is an HR export (CSV with a scope file, or JSON), or "zoho-people", "workday" or
// "darwinbox" to read that HR system directly; then the scope file gives source and resources,
// and the ZOHO_*, WORKDAY_* or DARWINBOX_* settings the connection.
export async function readHrInput(input, scopePath) {
  if (input === "zoho-people") {
    if (!scopePath) throw Error("Supply a JSON scope file (source, resources) after zoho-people");
    const { resolveEnvSecrets } = await import("../../lib/secrets.mjs");
    await resolveEnvSecrets(["ZOHO_ACCESS_TOKEN", "ZOHO_REFRESH_TOKEN", "ZOHO_CLIENT_SECRET"]);
    const { collectZohoPeople, zohoPeopleSettings } = await import("../zoho-people/index.mjs");
    const { source, resources, hrRevision } = JSON.parse(await readFile(scopePath, "utf8"));
    const feed = await collectZohoPeople({ ...zohoPeopleSettings(), source });
    return { source, hrObserved: feed.hrObserved, hrRevision, resources, employees: feed.employees };
  }
  if (input === "workday" || input === "darwinbox") {
    if (!scopePath) throw Error(`Supply a JSON scope file (source, resources) after ${input}`);
    const { resolveEnvSecrets } = await import("../../lib/secrets.mjs");
    await resolveEnvSecrets(input === "workday" ? ["WORKDAY_PASSWORD", "WORKDAY_TOKEN"] : ["DARWINBOX_API_KEY", "DARWINBOX_DATASET_KEY", "DARWINBOX_PASSWORD"]);
    const { source, resources, hrRevision } = JSON.parse(await readFile(scopePath, "utf8"));
    const feed = input === "workday"
      ? await (await import("./workday.mjs")).collectWorkday((await import("./workday.mjs")).workdaySettings())
      : await (await import("./darwinbox.mjs")).collectDarwinbox((await import("./darwinbox.mjs")).darwinboxSettings());
    return { source, hrObserved: feed.hrObserved, hrRevision, resources, employees: feed.employees };
  }
  const content = await readFile(input, "utf8");
  if (!input.toLowerCase().endsWith(".csv")) {
    if (scopePath) throw Error("A separate scope file applies only to CSV input");
    return JSON.parse(content);
  }
  if (!scopePath) throw Error("Supply a JSON scope file after the HR CSV path");
  const { source, hrObserved, hrRevision, resources, columns } =
    JSON.parse(await readFile(scopePath, "utf8"));
  const fields = ["id", "status", "role"];
  if (columns?.businessRole !== undefined) fields.push("businessRole");
  const names = fields.map((field) => columns?.[field]);
  if (names.some((name) => typeof name !== "string" || !name.trim()) ||
      new Set(names).size !== names.length) {
    throw Error("Map id, status and role to distinct CSV headers");
  }
  let rows;
  try {
    rows = parse(content, { bom: true, skip_empty_lines: true, record_delimiter: ["\r\n", "\n", "\r"] });
  } catch {
    throw Error("Malformed HR CSV. Check quoting and the number of columns");
  }
  const header = rows.shift() ?? [];
  if (names.some((name) => header.filter((h) => h === name).length !== 1)) {
    throw Error("Missing or duplicate mapped HR CSV header");
  }
  const [id, status, role, businessRole] = names.map((name) => header.indexOf(name));
  const employees = rows.map((row) => ({
    id: row[id],
    status: row[status],
    role: row[role] || null,
    ...(businessRole === undefined ? {} : { businessRole: row[businessRole] }),
  }));
  return { source, hrObserved, hrRevision, resources, employees };
}
