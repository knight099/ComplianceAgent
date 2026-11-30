// Runs the configured SIEM and ticketing integrations for one organization. Called by the
// collection monitor (only the active monitor runs it). Progress is stored per integration, so a
// restart resumes where it stopped; SIEM delivery is at-least-once with stable event IDs, and
// tickets are found by a correlation key before one is created, so a crash never duplicates them.
import { organizationTransaction, scopedQuery } from "./store.mjs";
import { siemClient, ticketClient, siemKinds, correlationKey } from "./integrations.mjs";

const BATCH = 200;
const TERMINAL = ["verified", "rejected", "expired"];
const q = (org, sql, params) => scopedQuery("integration", org, sql, params);
const iso = (t) => new Date(t).toISOString();
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined && o?.[k] !== null).map((k) => [k, o[k]]));

const conditionLabel = {
  freshness: "data is out of date",
  database: "database checks failed",
  verification_overdue: "independent verification overdue",
};

async function ensureStatus(org, c) {
  const created = await organizationTransaction("integration", org, async (db) => {
    const r = await db.query(
      "INSERT INTO integration_status(organization_id,integration,kind) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
      [org, c.id, c.type],
    );
    if (!r.rowCount) {
      await db.query("UPDATE integration_status SET kind=$3 WHERE organization_id=$1 AND integration=$2 AND kind<>$3", [org, c.id, c.type]);
      return false;
    }
    if (siemKinds.includes(c.type) && !c.history) {
      // Start from now: skip earlier vault entries and alert transitions.
      await db.query(
        `UPDATE integration_status SET ledger_seq=coalesce((SELECT max(e.seq) FROM evidence_ledger e WHERE e.organization_id=$1),0)
         WHERE organization_id=$1 AND integration=$2`, [org, c.id]);
      await db.query(
        `INSERT INTO integration_alert_events(organization_id,integration,alert_id,transition)
         SELECT $1,$2,a.id,t.transition FROM collection_alerts a CROSS JOIN (VALUES ('opened'),('resolved')) t(transition)
         WHERE a.organization_id=$1 AND (t.transition='opened' OR a.resolved_at IS NOT NULL) ON CONFLICT DO NOTHING`, [org, c.id]);
    }
    return true;
  });
  const { rows: [s] } = await q(org, "SELECT * FROM integration_status WHERE organization_id=$1 AND integration=$2", [org, c.id]);
  return { ...s, created };
}

async function record(org, c, outcome) {
  if (outcome.error)
    await q(org,
      `UPDATE integration_status SET last_attempt_at=clock_timestamp(), last_error=$3, consecutive_failures=consecutive_failures+1
       WHERE organization_id=$1 AND integration=$2`, [org, c.id, String(outcome.error).slice(0, 500)]);
  else
    await q(org,
      `UPDATE integration_status SET last_attempt_at=clock_timestamp(), last_success_at=clock_timestamp(), last_error=NULL,
       consecutive_failures=0, sent=sent+$3 WHERE organization_id=$1 AND integration=$2`, [org, c.id, outcome.sent ?? 0]);
}

// ---- SIEM events ------------------------------------------------------------------------------

function vaultEvent(org, e, extra) {
  const base = {
    id: `${org}:vault:${e.seq}`,
    time: iso(e.recorded_at),
    organization: org,
    severity: "informational",
    vault: { seq: Number(e.seq), table: e.source_table, key: e.source_key, operation: e.operation, entryHash: e.entry_hash, recordHash: e.payload_sha256 },
  };
  const snap = e.snapshot ?? {};
  if (e.operation === "purge")
    return { ...base, category: "retention", action: "evidence.purged", subject: `${e.source_table}/${e.source_key}`, details: {} };
  switch (e.source_table) {
    case "access_removals":
      return {
        ...base,
        category: "access_removal",
        action: "removal." + snap.state,
        severity: ["failed", "reopened"].includes(snap.state) ? "high" : snap.state === "proposed" ? "medium" : "informational",
        actor: snap.state === "proposed" ? snap.proposer : snap.approver ?? undefined,
        subject: snap.id,
        details: pick(snap, ["employee", "system", "source", "account", "action", "state", "proposer", "approver", "attempts", "approval_expires_at"]),
      };
    case "removal_attempts":
      return {
        ...base,
        category: "access_removal",
        action: "removal.attempt" + (snap.outcome ? "." + snap.outcome : ".started"),
        severity: ["failed", "abandoned"].includes(snap.outcome) ? "high" : "informational",
        actor: snap.executor,
        subject: snap.removal_id,
        details: pick(snap, ["attempt", "executor", "outcome", "started_at", "finished_at"]),
      };
    case "admin_events":
      return { ...base, category: "administration", action: extra?.action ?? "admin.event", actor: extra?.actor, subject: extra?.target, details: {} };
    case "ai_activity":
      return {
        ...base,
        category: "ai",
        action: "ai." + (extra?.operation ?? "request"),
        actor: extra?.actor,
        details: pick(extra, ["provider", "model", "mode", "outcome", "model_calls", "masked", "latency_ms"]),
      };
    case "incident_activity":
      return { ...base, category: "incident", action: "incident." + (extra?.kind ?? "activity"), actor: extra?.actor, subject: extra?.review_id, details: {} };
    default:
      return { ...base, category: "evidence", action: e.source_table + "." + (e.operation === "update" ? "changed" : "recorded"), subject: e.source_key, details: {} };
  }
}

async function vaultBatch(org, after) {
  const { rows } = await q(org,
    `SELECT e.seq::text AS seq, e.source_table, e.source_key, e.operation, e.payload_sha256, e.entry_hash, e.snapshot, e.recorded_at
     FROM evidence_ledger e WHERE e.organization_id=$1 AND e.seq>$2 ORDER BY e.seq LIMIT $3`, [org, after, BATCH]);
  const keys = (t) => rows.filter((r) => r.source_table === t && r.operation !== "purge").map((r) => r.source_key);
  const lookups = {};
  const load = async (table, keyCol, cols) => {
    const k = keys(table);
    if (!k.length) return;
    const { rows: found } = await q(org, `SELECT ${keyCol}::text AS k, ${cols} FROM ${table} WHERE organization_id=$1 AND ${keyCol}::text = ANY($2)`, [org, k]);
    for (const f of found) lookups[table + "\u0000" + f.k] = f;
  };
  await load("admin_events", "id", "actor, action, target");
  await load("ai_activity", "id", "actor, operation, provider, model, mode, outcome, model_calls, masked, latency_ms");
  await load("incident_activity", "event_id", "actor, kind, review_id");
  return rows.map((e) => vaultEvent(org, e, lookups[e.source_table + "\u0000" + e.source_key]));
}

async function alertBatch(org, id) {
  const { rows } = await q(org,
    `SELECT a.id::text AS id, a.source, a.condition, a.detail, a.proposal_id, t.transition,
       CASE WHEN t.transition='opened' THEN a.opened_at ELSE a.resolved_at END AS at
     FROM collection_alerts a CROSS JOIN (VALUES ('opened'),('resolved')) t(transition)
     WHERE a.organization_id=$1 AND (t.transition='opened' OR a.resolved_at IS NOT NULL)
       AND NOT EXISTS (SELECT FROM integration_alert_events s WHERE s.organization_id=$1 AND s.integration=$2
                       AND s.alert_id=a.id AND s.transition=t.transition)
     ORDER BY at, a.id, t.transition DESC LIMIT $3`, [org, id, BATCH]);
  return rows.map((a) => ({
    id: `${org}:alert:${a.id}:${a.transition}`,
    time: iso(a.at),
    organization: org,
    category: "collection_alert",
    action: "alert." + a.transition,
    severity: a.transition === "opened" ? "high" : "informational",
    subject: a.source,
    details: pick(a, ["condition", "detail", "proposal_id"]),
    alert: { id: a.id, transition: a.transition },
  }));
}

async function syncSiem(org, c, status, client) {
  let sent = 0;
  let seq = Number(status.ledger_seq);
  for (let round = 0; round < 10; round++) {
    const vault = await vaultBatch(org, seq);
    const alerts = await alertBatch(org, c.id);
    const events = [...vault, ...alerts].map(({ alert, ...e }) => e);
    if (!events.length) break;
    await client.send(events);
    const last = vault.length ? vault[vault.length - 1].vault.seq : seq;
    await organizationTransaction("integration", org, async (db) => {
      await db.query("UPDATE integration_status SET ledger_seq=$3 WHERE organization_id=$1 AND integration=$2", [org, c.id, last]);
      for (const a of alerts)
        await db.query(
          "INSERT INTO integration_alert_events(organization_id,integration,alert_id,transition) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
          [org, c.id, a.alert.id, a.alert.transition]);
    });
    seq = last;
    sent += events.length;
    if (vault.length < BATCH && alerts.length < BATCH) break;
  }
  return sent;
}

// ---- Tickets ----------------------------------------------------------------------------------

const link = (path) => (process.env.PUBLIC_URL ? process.env.PUBLIC_URL.replace(/\/+$/, "") + path : null);

export function alertTicket(a) {
  const what = conditionLabel[a.condition] ?? a.condition;
  return {
    summary: `ComplyOS: ${a.source}: ${what}`,
    severity: "high",
    description: [
      `ComplyOS opened a collection alert for source "${a.source}": ${what}.`,
      `Detail: ${a.detail}`,
      `Opened: ${iso(a.opened_at)}`,
      "The ticket is closed automatically when ComplyOS sees the source recover.",
      link("/operations") ? `Open in ComplyOS: ${link("/operations")}` : "",
    ].filter(Boolean).join("\n"),
  };
}

export function removalTicket(r, identifiers) {
  const who = identifiers ? ` for ${r.employee} (${r.account})` : "";
  return {
    summary: `ComplyOS: approve access removal in ${r.system}${identifiers ? " for " + r.employee : ""}`,
    severity: "medium",
    description: [
      `${r.proposer} proposed removing access${who} in ${r.system} (${r.source}).`,
      `Action: ${r.action}`,
      `Removal ID: ${r.id}`,
      "A second person must approve it in ComplyOS. ComplyOS runs the removal, checks it independently and updates this ticket at each step. The ticket is closed when the removal is verified, rejected or expires.",
      link("/leavers") ? `Open in ComplyOS: ${link("/leavers")}` : "",
    ].filter(Boolean).join("\n"),
  };
}

export function removalUpdate(r) {
  switch (r.state) {
    case "approved": return `Approved by ${r.approver}. Waiting for the executor${r.approval_expires_at ? ` (approval expires ${iso(r.approval_expires_at)})` : ""}.`;
    case "leased": return `The executor started the removal (attempt ${r.attempts}).`;
    case "executed": return "The removal ran. Waiting for the independent re-check.";
    case "failed": return `The removal failed on attempt ${r.attempts}. See ComplyOS for details; it can be retried.`;
    case "reopened": return "The independent re-check found that access remains. The removal was reopened.";
    case "verified": return "Verified: a fresh independent check confirms the access is removed.";
    case "rejected": return `Rejected by ${r.approver ?? "the approver"}.`;
    case "expired": return "The approval expired before the removal ran. Propose it again if still needed.";
    case "proposed": return "Proposed again. Waiting for approval.";
    default: return `State changed to ${r.state}.`;
  }
}

async function upsertTicket(org, c, kind, id, t, state, status = "open") {
  await q(org,
    `INSERT INTO integration_tickets(organization_id,integration,subject_kind,subject_id,ticket_ref,ticket_number,ticket_url,last_state,status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (organization_id,integration,subject_kind,subject_id) DO UPDATE SET last_state=excluded.last_state,
       status=excluded.status, updated_at=clock_timestamp()`,
    [org, c.id, kind, id, t.ref, t.number, t.url, state, status]);
}

async function openTicket(org, c, client, kind, id, content, state) {
  const key = correlationKey(org, kind, id);
  const t = (await client.find(key)) ?? (await client.create(key, content));
  await upsertTicket(org, c, kind, id, t, state);
  return t;
}

async function syncTickets(org, c, client) {
  let changed = 0;
  if (c.subjects.includes("collection_alert")) {
    const { rows } = await q(org,
      `SELECT a.id::text AS id, a.source, a.condition, a.detail, a.opened_at, a.resolved_at,
         t.ticket_ref, t.ticket_number, t.ticket_url, t.status
       FROM collection_alerts a LEFT JOIN integration_tickets t ON t.organization_id=a.organization_id AND t.integration=$2
         AND t.subject_kind='collection_alert' AND t.subject_id=a.id::text
       WHERE a.organization_id=$1 AND ((a.resolved_at IS NULL AND t.subject_id IS NULL) OR (t.status='open' AND a.resolved_at IS NOT NULL))
       ORDER BY a.opened_at LIMIT 50`, [org, c.id]);
    for (const a of rows) {
      if (!a.resolved_at) await openTicket(org, c, client, "collection_alert", a.id, alertTicket(a), "open");
      else {
        await client.close(a.ticket_ref, `Resolved in ComplyOS at ${iso(a.resolved_at)}: ${a.detail}`);
        await upsertTicket(org, c, "collection_alert", a.id, { ref: a.ticket_ref, number: a.ticket_number, url: a.ticket_url }, "resolved", "closed");
      }
      changed++;
    }
  }
  if (c.subjects.includes("access_removal")) {
    const { rows } = await q(org,
      `SELECT r.id::text AS id, r.employee, r.system, r.source, r.account, r.action, r.state, r.proposer, r.approver,
         r.approval_expires_at, r.attempts, t.ticket_ref, t.ticket_number, t.ticket_url, t.last_state
       FROM access_removals r LEFT JOIN integration_tickets t ON t.organization_id=r.organization_id AND t.integration=$2
         AND t.subject_kind='access_removal' AND t.subject_id=r.id::text
       WHERE r.organization_id=$1 AND ((t.subject_id IS NULL AND r.state <> ALL($3)) OR (t.status='open' AND t.last_state<>r.state))
       ORDER BY r.created_at LIMIT 50`, [org, c.id, TERMINAL]);
    for (const r of rows) {
      let t = r.ticket_ref ? { ref: r.ticket_ref, number: r.ticket_number, url: r.ticket_url } : null;
      if (!t) {
        t = await openTicket(org, c, client, "access_removal", r.id, removalTicket(r, c.identifiers), "proposed");
        if (r.state === "proposed") {
          changed++;
          continue;
        }
      }
      if (TERMINAL.includes(r.state)) {
        await client.close(t.ref, removalUpdate(r));
        await upsertTicket(org, c, "access_removal", r.id, t, r.state, "closed");
      } else {
        await client.comment(t.ref, removalUpdate(r));
        await upsertTicket(org, c, "access_removal", r.id, t, r.state);
      }
      changed++;
    }
  }
  return changed;
}

// ---- Runner -----------------------------------------------------------------------------------

const clients = new Map();
function clientFor(c, fetchImpl) {
  const k = c.id + (fetchImpl === fetch ? "" : ":custom");
  if (!clients.has(k) || clients.get(k).config !== c)
    clients.set(k, { config: c, client: siemKinds.includes(c.type) ? siemClient(c, fetchImpl) : ticketClient(c, fetchImpl) });
  return clients.get(k).client;
}

export async function runIntegrations(org, configs, { fetchImpl = fetch, force = false } = {}) {
  const results = [];
  for (const c of configs) {
    const status = await ensureStatus(org, c);
    const failures = Number(status.consecutive_failures);
    // Back off after failures: 1, 2, 4 … up to 60 minutes.
    const wait = failures ? Math.min(3600, 60 * 2 ** Math.min(failures - 1, 6)) * 1000 : 0;
    if (!force && failures && Date.now() - Date.parse(status.last_attempt_at) < wait) {
      results.push({ id: c.id, skipped: "backing off after errors" });
      continue;
    }
    try {
      const client = clientFor(c, fetchImpl);
      const sent = siemKinds.includes(c.type) ? await syncSiem(org, c, status, client) : await syncTickets(org, c, client);
      await record(org, c, { sent });
      results.push({ id: c.id, sent });
    } catch (e) {
      await record(org, c, { error: e.message });
      results.push({ id: c.id, error: e.message });
    }
  }
  return results;
}

export async function integrationStatus(org, scope = "assessment") {
  const { rows } = await scopedQuery(scope, org,
    `SELECT s.integration AS id, s.kind, s.sent::int AS sent, s.last_attempt_at, s.last_success_at, s.last_error, s.consecutive_failures,
       (SELECT count(*)::int FROM integration_tickets t WHERE t.organization_id=s.organization_id AND t.integration=s.integration AND t.status='open') AS open_tickets
     FROM integration_status s WHERE s.organization_id=$1 ORDER BY s.integration`, [org]);
  return rows;
}
