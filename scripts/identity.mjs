import { database } from "../lib/store.mjs";
import { issue, revoke, setOperatorRole } from "../lib/identities.mjs";
const [operation, kind, name, source] = process.argv.slice(2);
const db = database();
try {
  const organization = process.env.COMPLYOS_ORGANIZATION_ID ?? "installation";
  if (operation === "create-organization" && /^[A-Za-z0-9_.-]{1,80}$/.test(kind ?? ""))
    await db.query("INSERT INTO organizations(id) VALUES($1) ON CONFLICT DO NOTHING", [kind]);
  else if (operation === "set-role" && kind === "operator")
    await setOperatorRole(db, name, source, organization);
  else if (operation === "set-approver" && kind === "operator" && ["yes", "no"].includes(source)) {
    // Server-side only (needs database access): the way to name the first approvers when an
    // organization has a single administrator. In the app, a second administrator must confirm.
    const r = await db.query("UPDATE access_identities SET can_approve=$1 WHERE kind='operator' AND name=$2 AND organization_id=$3 AND revoked_at IS NULL",
      [source === "yes", name, organization]);
    if (!r.rowCount) throw Error("Active operator not found");
    await db.query("INSERT INTO admin_events(organization_id,actor,action,target,detail) VALUES ($1,'server-cli','update_operator',$2,$3)",
      [organization, name, JSON.stringify({ canApprove: source === "yes" })]);
    console.log(name, source === "yes" ? "may now approve removals" : "may no longer approve removals");
  }
  else if (operation === "issue")
    console.log(
      kind === "operator"
        ? await issue(db, kind, name, null, source, organization)
        : await issue(db, kind, name, source, undefined, organization),
    );
  else if (operation === "revoke") {
    if (!(await revoke(db, kind, name, organization)))
      throw Error("Active identity not found");
    console.log("Revoked", kind, name);
  } else throw Error("Use create-organization ID, issue, set-role operator NAME ROLE, set-approver operator NAME yes|no, or revoke");
} finally {
  await db.end();
}
