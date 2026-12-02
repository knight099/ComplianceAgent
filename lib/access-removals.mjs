// Two-person removal of a leaver's access in GitHub, AWS IAM or Entra ID.
//
// 1. An operator proposes removal of one account, bound to the leaver report that showed
//    the access (system, source, account and report are fixed at proposal time).
// 2. A different, authorized operator approves or rejects it.
// 3. A source-bound executor on the customer network leases the approved removal, checks
//    the target again, performs only that action and returns a receipt.
// 4. The next independent leaver report for that source decides the outcome: NO_ACCESS
//    marks the removal verified, ACCESS_RETAINED reopens it. ComplyOS never marks a
//    removal done on the executor's word alone.
import { randomUUID } from "node:crypto";
import { organizationTransaction, scopedQuery } from "./store.mjs";

export const actions = {
  github: { action: "github.remove_member", label: "Remove from the GitHub organization (membership, teams and outside collaborator access)" },
  aws: { action: "aws.disable_credentials", label: "Deactivate the IAM user's access keys, service credentials, SSH keys and signing certificates, remove the console password, add a deny-all policy (blocks assuming roles and any other path), and remove Identity Center account assignments and group memberships. Nothing is deleted; role sessions issued earlier expire on their own." },
  entra: { action: "entra.disable_account", label: "Disable the Entra ID account and revoke its sign-in sessions" },
  mysql: { action: "mysql.lock_account", label: "Lock the MySQL account and end its open sessions. Nothing is dropped; the account can be unlocked if the removal was wrong." },
  sqlserver: { action: "sqlserver.disable_login", label: "Disable the SQL Server login and end its open sessions. Nothing is dropped; the login can be enabled again if the removal was wrong." },
  okta: { action: "okta.suspend_user", label: "Suspend the Okta user (blocks sign-in; reversible with unsuspend) and clear their sessions and OAuth tokens. Nothing is deleted." },
  ad: { action: "ad.disable_account", label: "Disable the Active Directory account. Nothing is deleted or moved and group memberships stay, so it can be re-enabled; Kerberos tickets already issued expire on their own (10 hours by default)." },
  snowflake: { action: "snowflake.disable_user", label: "Disable the Snowflake user: running queries are aborted and sign-in is blocked. Nothing is dropped; it can be enabled again." },
  m365: { action: "m365.remove_anyone_links", label: "Remove the file's \"Anyone with the link\" sharing links (people with direct access keep it)" },
};
const leaseSeconds = 300;
// How long an approval stays valid before execution must start (default 24 hours).
export function approvalMinutes(env = process.env) {
  const n = Number(env.APPROVAL_TTL_MINUTES ?? 1440);
  return Number.isFinite(n) ? Math.min(Math.max(Math.round(n), 5), 43200) : 1440;
}

export class RemovalError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export function individualSignIn(env = process.env) {
  return ["named", "oidc", "saml"].includes(env.AUTH_MODE);
}

export function mayApprove(operator, env = process.env) {
  if (individualSignIn(env) && operator.can_approve === true) return true; // granted by an administrator in the app
  try {
    const names = JSON.parse(env.REMEDIATION_APPROVERS || "{}")[operator.organization_id];
    return individualSignIn(env) && Array.isArray(names) && names.includes(operator.name);
  } catch {
    return false;
  }
}

export async function listRemovals(organization, employee) {
  const { rows } = await scopedQuery(
    "assessment",
    organization,
    `SELECT id, employee, system, source, account, action, state, proposer, reason, approver, decided_at,
       decision_note, attempts, receipt, executed_at, verified_at, verification_report, evidence_report, evidence_kind, target, approval_expires_at, created_at, updated_at
     FROM access_removals WHERE organization_id=$1 AND ($2::text IS NULL OR employee=$2)
     ORDER BY created_at DESC LIMIT 500`,
    [organization, employee ?? null],
  );
  return rows;
}

export async function proposeRemoval(operator, { employee, system, source, reason, account }) {
  if (!individualSignIn()) throw new RemovalError("Individual operator sign-in required", 403);
  if (!Object.hasOwn(actions, system) || system === "m365") throw new RemovalError("Unsupported system", 400);
  if (typeof employee !== "string" || !employee || employee.length > 200 || typeof source !== "string" || !source)
    throw new RemovalError("Invalid removal target", 400);
  if (account !== undefined && (typeof account !== "string" || !account || account.length > 200))
    throw new RemovalError("Invalid account", 400);
  const why = typeof reason === "string" ? reason.trim().slice(0, 1000) : "";
  return organizationTransaction("assessment", operator.organization_id, async (db) => {
    // The latest report for this source must still show retained access for this person.
    // A person can hold several accounts in one source (for example an IAM user and an
    // Identity Center user): each retained account gets its own removal.
    const { rows } = await db.query(
      `SELECT DISTINCT ON (x->>'account') r.id, r.observed_at, x->>'account' AS account
       FROM (SELECT id, observed_at, report FROM leaver_access_reports
             WHERE organization_id=$1 AND system=$2 AND source=$3 ORDER BY observed_at DESC, id LIMIT 1) r,
            jsonb_array_elements(r.report->'results') x
       WHERE x->>'employeeId'=$4 AND x->>'decision'='ACCESS_RETAINED' AND x->>'account' IS NOT NULL
         AND ($5::text IS NULL OR x->>'account'=$5)
       ORDER BY x->>'account'`,
      [operator.organization_id, system, source, employee, account ?? null],
    );
    if (!rows.length) throw new RemovalError("The latest report does not show retained access for this person", 409);
    const ids = [];
    for (const row of rows) {
      const id = randomUUID();
      await db.query("SAVEPOINT one_account");
      try {
        await db.query(
          `INSERT INTO access_removals(organization_id,id,employee,system,source,account,action,evidence_report,evidence_observed_at,proposer,reason)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [operator.organization_id, id, employee, system, source, row.account, actions[system].action, row.id,
            row.observed_at, operator.name, why],
        );
        await db.query("RELEASE SAVEPOINT one_account");
        ids.push(id);
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT one_account");
        if (error.code !== "23505") throw error; // that account already has a removal in progress
      }
    }
    if (!ids.length) throw new RemovalError("A removal for this account is already in progress", 409);
    return { id: ids[0], ids, accounts: rows.length };
  });
}

export async function decideRemoval(operator, { id, decision, note }) {
  if (!mayApprove(operator)) throw new RemovalError("You are not an authorized approver", 403);
  if (!["approve", "reject"].includes(decision)) throw new RemovalError("Decision must be approve or reject", 400);
  return organizationTransaction("assessment", operator.organization_id, async (db) => {
    const { rows } = await db.query(
      "SELECT proposer, state FROM access_removals WHERE organization_id=$1 AND id=$2 FOR UPDATE",
      [operator.organization_id, id],
    );
    if (!rows.length) throw new RemovalError("Removal not found", 404);
    if (rows[0].state !== "proposed") throw new RemovalError("This removal has already been decided", 409);
    if (rows[0].proposer === operator.name) throw new RemovalError("A second person must approve", 403);
    await db.query(
      `UPDATE access_removals SET state=$3, approver=$4, decided_at=clock_timestamp(), decision_note=$5, updated_at=clock_timestamp(),
         approval_expires_at=CASE WHEN $3='approved' THEN clock_timestamp() + make_interval(mins => $6) END
       WHERE organization_id=$1 AND id=$2`,
      [operator.organization_id, id, decision === "approve" ? "approved" : "rejected", operator.name,
        typeof note === "string" ? note.slice(0, 1000) : null, approvalMinutes()],
    );
    return { state: decision === "approve" ? "approved" : "rejected" };
  });
}

// Request removal of a file's public links, bound to the latest sharing review that shows them.
export async function proposeSharingFix(operator, { source, driveId, itemId, reason }) {
  if (!individualSignIn()) throw new RemovalError("Individual operator sign-in required", 403);
  if (![source, driveId, itemId].every((v) => typeof v === "string" && v.length > 0 && v.length <= 200))
    throw new RemovalError("Invalid file reference", 400);
  return organizationTransaction("assessment", operator.organization_id, async (db) => {
    const { rows } = await db.query(
      `SELECT r.id, r.observed_at, f AS finding
       FROM (SELECT id, observed_at, report FROM sharing_reviews WHERE organization_id=$1 AND source=$2
             ORDER BY observed_at DESC, id LIMIT 1) r,
            jsonb_array_elements(r.report->'findings') f
       WHERE f->>'driveId'=$3 AND f->>'itemId'=$4`,
      [operator.organization_id, source, driveId, itemId],
    );
    if (!rows.length) throw new RemovalError("The latest sharing review does not show a public link on this file", 409);
    const f = rows[0].finding;
    const id = randomUUID();
    try {
      await db.query(
        `INSERT INTO access_removals(organization_id,id,employee,system,source,account,action,evidence_report,evidence_observed_at,
           proposer,reason,evidence_kind,target)
         VALUES ($1,$2,$3,'m365',$4,$5,'m365.remove_anyone_links',$6,$7,$8,$9,'sharing',$10)`,
        [operator.organization_id, id, "file:" + itemId, source, driveId + "/" + itemId, rows[0].id, rows[0].observed_at,
          operator.name, typeof reason === "string" ? reason.slice(0, 1000) : "",
          JSON.stringify({ driveId, itemId, name: f.name, webUrl: f.webUrl })],
      );
    } catch (error) {
      if (error.code === "23505") throw new RemovalError("A fix for this file is already in progress", 409);
      throw error;
    }
    return { id };
  });
}

// A complete sharing review decides executed link removals for that tenant.
export async function verifySharingFixes(organization, reportId, report, db) {
  const still = new Set(report.findings.map((f) => f.driveId + "/" + f.itemId));
  const { rows } = await db.query(
    `SELECT id, account FROM access_removals WHERE organization_id=$1 AND system='m365' AND source=$2
       AND state='executed' AND executed_at <= $3`,
    [organization, report.source, report.observedAt],
  );
  let verified = 0, reopened = 0;
  for (const r of rows) {
    const open = still.has(r.account);
    if (!open && !report.coverage?.complete) continue; // a partial scan cannot prove removal
    const state = open ? "reopened" : "verified";
    await db.query(
      `UPDATE access_removals SET state=$3, verification_report=$4,
         verified_at=CASE WHEN $3='verified' THEN clock_timestamp() END, updated_at=clock_timestamp()
       WHERE organization_id=$1 AND id=$2`,
      [organization, r.id, state, reportId],
    );
    open ? reopened++ : verified++;
  }
  return { verified, reopened };
}

// Executor: lease the oldest approved (or expired-lease) removal for its own source.
export async function leaseRemoval(executor) {
  return organizationTransaction("assessment", executor.organization_id, async (db) => {
    const org = executor.organization_id, source = executor.source;
    // 1. An attempt whose lease ran out without a receipt was abandoned (executor crashed or lost its connection).
    await db.query(
      `UPDATE removal_attempts a SET outcome='abandoned', finished_at=clock_timestamp(),
         detail='No receipt before the lease ended; the removal will be retried'
       FROM access_removals r
       WHERE a.organization_id=$1 AND r.organization_id=$1 AND r.id=a.removal_id AND r.source=$2
         AND a.finished_at IS NULL AND a.lease_until < clock_timestamp()`, [org, source]);
    // 2. Approvals not started in time expire and need a new request and approval.
    await db.query(
      `UPDATE access_removals SET state='expired', updated_at=clock_timestamp()
       WHERE organization_id=$1 AND source=$2 AND state='approved' AND approval_expires_at < clock_timestamp()`, [org, source]);
    // 3. Work abandoned five times is failed.
    await db.query(
      `UPDATE access_removals SET state='failed', lease_holder=NULL, lease_until=NULL, updated_at=clock_timestamp(),
         receipt='{"outcome":"failed","detail":"The executor did not report back after 5 attempts"}'
       WHERE organization_id=$1 AND source=$2 AND state='leased' AND lease_until < clock_timestamp() AND attempts >= 5`, [org, source]);
    // 4. Lease the oldest approved removal, or retry one whose lease ran out. A retry of work already
    //    started is allowed past the approval window: every action is idempotent and finishing is safer.
    const { rows } = await db.query(
      `UPDATE access_removals SET state='leased', lease_holder=$3, attempts=attempts+1,
         lease_until=clock_timestamp() + make_interval(secs => $4), updated_at=clock_timestamp()
       WHERE organization_id=$1 AND id = (
         SELECT id FROM access_removals WHERE organization_id=$1 AND source=$2
           AND ((state='approved' AND approval_expires_at >= clock_timestamp())
                OR (state='leased' AND lease_until < clock_timestamp()))
           AND attempts < 5
         ORDER BY decided_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING id, employee, system, source, account, action, attempts, target, lease_until`,
      [org, source, executor.name, leaseSeconds]);
    const work = rows[0];
    if (!work) return null;
    await db.query(
      "INSERT INTO removal_attempts(organization_id,removal_id,attempt,executor,lease_until) VALUES ($1,$2,$3,$4,$5)",
      [org, work.id, work.attempts, executor.name, work.lease_until]);
    const { lease_until, ...out } = work;
    return { ...out, attempt: work.attempts, idempotencyKey: work.id };
  });
}

// A long-running action keeps its lease alive so no second executor starts the same removal.
// Only the current holder can renew, and only before the lease has run out.
export async function renewLease(executor, { id }) {
  return organizationTransaction("assessment", executor.organization_id, async (db) => {
    const { rows } = await db.query(
      `UPDATE access_removals SET lease_until=clock_timestamp() + make_interval(secs => $5), updated_at=clock_timestamp()
       WHERE organization_id=$1 AND id=$2 AND source=$3 AND state='leased' AND lease_holder=$4 AND lease_until > clock_timestamp()
       RETURNING attempts, lease_until`, [executor.organization_id, id, executor.source, executor.name, leaseSeconds]);
    if (!rows.length) throw new RemovalError("No active lease for this removal", 409);
    await db.query(
      `UPDATE removal_attempts SET lease_until=$4 WHERE organization_id=$1 AND removal_id=$2 AND attempt=$3 AND finished_at IS NULL`,
      [executor.organization_id, id, rows[0].attempts, rows[0].lease_until]);
    return { leaseUntil: rows[0].lease_until };
  });
}

export async function listAttempts(organization, removalId) {
  const { rows } = await scopedQuery("assessment", organization,
    `SELECT attempt, executor, started_at, lease_until, finished_at, outcome, detail FROM removal_attempts
     WHERE organization_id=$1 AND removal_id=$2 ORDER BY attempt`, [organization, removalId]);
  return rows;
}

export async function completeRemoval(executor, { id, outcome, detail }) {
  if (!["executed", "failed"].includes(outcome)) throw new RemovalError("Outcome must be executed or failed", 400);
  return organizationTransaction("assessment", executor.organization_id, async (db) => {
    const { rowCount } = await db.query(
      `UPDATE access_removals SET state=$4, receipt=$5, executed_at=CASE WHEN $4='executed' THEN clock_timestamp() END,
         lease_holder=NULL, lease_until=NULL, updated_at=clock_timestamp()
       WHERE organization_id=$1 AND id=$2 AND source=$3 AND state='leased' AND lease_holder=$6`,
      [executor.organization_id, id, executor.source, outcome,
        JSON.stringify({ outcome, detail: String(detail ?? "").slice(0, 2000), executor: executor.name }), executor.name],
    );
    if (!rowCount) throw new RemovalError("No active lease for this removal", 409);
    await db.query(
      `UPDATE removal_attempts SET outcome=$4, detail=$5, finished_at=clock_timestamp()
       WHERE organization_id=$1 AND removal_id=$2 AND executor=$3 AND (finished_at IS NULL OR outcome='abandoned')
         AND attempt = (SELECT max(attempt) FROM removal_attempts WHERE organization_id=$1 AND removal_id=$2)`,
      [executor.organization_id, id, executor.name, outcome, String(detail ?? "").slice(0, 2000)]);
    return { state: outcome };
  });
}

// Called when a new leaver report arrives: decide executed removals for that source.
export async function verifyRemovals(organization, reportId, report, db) {
  const decisions = new Map(report.results.map((r) => [r.employeeId + "\u0000" + (r.account ?? ""), r.decision]));
  const { rows } = await db.query(
    `SELECT id, employee, account FROM access_removals
     WHERE organization_id=$1 AND system=$2 AND source=$3 AND state='executed' AND executed_at <= $4`,
    [organization, report.system, report.source, report.observedAt],
  );
  let verified = 0;
  let reopened = 0;
  for (const r of rows) {
    const decision = decisions.get(r.employee + "\u0000" + r.account) ?? decisions.get(r.employee + "\u0000");
    if (decision !== "NO_ACCESS" && decision !== "ACCESS_RETAINED") continue; // unknown: keep waiting
    const state = decision === "NO_ACCESS" ? "verified" : "reopened";
    await db.query(
      `UPDATE access_removals SET state=$3, verification_report=$4,
         verified_at=CASE WHEN $3='verified' THEN clock_timestamp() END, updated_at=clock_timestamp()
       WHERE organization_id=$1 AND id=$2`,
      [organization, r.id, state, reportId],
    );
    if (state === "verified") verified++;
    else reopened++;
  }
  return { verified, reopened };
}
