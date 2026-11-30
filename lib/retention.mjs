// Evidence retention and legal hold for one organization.
import { organizationTransaction, scopedQuery } from "./store.mjs";

export const categories = {
  laptop_and_device_evidence: "Laptop and device evidence",
  database_access_reviews: "Database access reviews",
  leaver_checks: "Leaver checks (GitHub, AWS, Entra)",
  sharing_reviews: "Microsoft 365 sharing reviews",
  ai_activity: "AI activity log",
};

export class RetentionError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export async function retentionStatus(org) {
  const q = (sql) => scopedQuery("assessment", org, sql, [org]).then((r) => r.rows);
  const [policies, holds] = await Promise.all([
    q("SELECT category, days, updated_by, updated_at FROM retention_policies WHERE organization_id=$1 ORDER BY category"),
    q("SELECT id, name, reason, scope, created_by, created_at, released_by, released_at FROM legal_holds WHERE organization_id=$1 ORDER BY created_at DESC"),
  ]);
  return { categories, policies, holds };
}

export async function setPolicy(admin, { category, days }) {
  if (!Object.hasOwn(categories, category)) throw new RetentionError("Unknown evidence category");
  if (days === null || days === "" || days === undefined) {
    await scopedQuery("assessment", admin.organization_id, "DELETE FROM retention_policies WHERE organization_id=$1 AND category=$2", [admin.organization_id, category]);
    return { category, days: null };
  }
  const n = Number(days);
  if (!Number.isInteger(n) || n < 30 || n > 3650) throw new RetentionError("Retention must be between 30 and 3650 days");
  await scopedQuery("assessment", admin.organization_id,
    `INSERT INTO retention_policies(organization_id,category,days,updated_by) VALUES ($1,$2,$3,$4)
     ON CONFLICT (organization_id,category) DO UPDATE SET days=excluded.days, updated_by=excluded.updated_by, updated_at=clock_timestamp()`,
    [admin.organization_id, category, n, admin.name]);
  return { category, days: n };
}

export async function placeHold(admin, { name, reason, scope }) {
  if (typeof name !== "string" || !name.trim() || name.length > 200) throw new RetentionError("Give the hold a name");
  if (typeof reason !== "string" || reason.length > 2000) throw new RetentionError("Reason is too long");
  if (!(scope === "all" || /^(employee|source):.{1,200}$/.test(scope ?? ""))) throw new RetentionError("Scope must be all, employee:<ID> or source:<name>");
  const { rows } = await scopedQuery("assessment", admin.organization_id,
    "INSERT INTO legal_holds(organization_id,name,reason,scope,created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id",
    [admin.organization_id, name.trim(), reason, scope, admin.name]);
  return { id: rows[0].id };
}

export async function releaseHold(admin, { id }) {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw new RetentionError("Invalid hold");
  const r = await scopedQuery("assessment", admin.organization_id,
    "UPDATE legal_holds SET released_by=$3, released_at=clock_timestamp() WHERE organization_id=$1 AND id=$2 AND released_at IS NULL",
    [admin.organization_id, id, admin.name]);
  if (r.rowCount !== 1) throw new RetentionError("Active hold not found", 404);
  return { released: id };
}

// Dry run returns what would be deleted; otherwise deletes and records each deletion in the vault.
export async function runRetention(org, actor, dryRun, scope = "assessment") {
  return organizationTransaction(scope, org, async (db) => {
    const { rows } = await db.query("SELECT * FROM public.retention_purge($1,$2)", [dryRun, actor]);
    return rows;
  });
}
