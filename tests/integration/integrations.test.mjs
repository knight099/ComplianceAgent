import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { database, migrate, organizationTransaction, saveAssessment } from "../../lib/store.mjs";
import { sweep } from "../../lib/collection-alerts.mjs";
import { completeRemoval, decideRemoval, leaseRemoval, proposeRemoval, verifyRemovals } from "../../lib/access-removals.mjs";
import { loadIntegrations } from "../../lib/integrations.mjs";
import { runIntegrations, integrationStatus } from "../../lib/integration-sync.mjs";
import { startMocks, mockSecrets, mockConfig } from "../helpers/integration-mocks.mjs";

const org = "integration-org";
const other = "integration-other";
after(() => database().end());

async function upload(o, decision, observedAt) {
  const r = { format: "complyos.leaver-access/v1", system: "github", source: "github:acme", observedAt, coverage: { members: true }, errors: [],
    results: [{ employeeId: "E7", account: "sam-roe", decision, ...(decision === "ACCESS_RETAINED" ? { paths: ["Organization member"] } : {}) }] };
  const payload = JSON.stringify(r);
  const id = createHash("sha256").update(payload).digest("hex");
  return organizationTransaction("assessment", o, async (db) => {
    await db.query(`INSERT INTO leaver_access_reports(organization_id,id,system,source,observed_at,submitted_by,report)
      VALUES ($1,$2,$3,$4,$5,'reader',$6)`, [o, id, r.system, r.source, r.observedAt, payload]);
    return verifyRemovals(o, id, r, db);
  });
}
const failingCollection = (o) => saveAssessment({ id: randomUUID(), source: "finance-db", observed: new Date().toISOString(), policy: "v1",
  results: [{ employeeId: "E7", role: "staff", resource: "payroll", decision: "UNKNOWN", evidence: { reason: "PostgreSQL collection failed" } }] }, "relay", o);

test("Splunk, Sentinel, ServiceNow and Jira follow alerts and removals, resume safely and stay per organization", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  process.env.AUTH_MODE = "named";
  process.env.REMEDIATION_APPROVERS = JSON.stringify({ [org]: ["alice", "bob"] });
  process.env.PUBLIC_URL = "https://complyos.example.com";
  const pool = database();
  await migrate();
  await pool.query("INSERT INTO organizations VALUES ($1), ($2) ON CONFLICT DO NOTHING", [org, other]);
  const mock = await startMocks();
  t.after(mock.close);
  const doc = mockConfig(mock.base);
  const configs = loadIntegrations("/cfg.json", (f) => (f === "/cfg.json" ? JSON.stringify(doc) : mockSecrets[f]));
  const alice = { name: "alice", organization_id: org }, bob = { name: "bob", organization_id: org };
  const executor = { name: "gh-exec", organization_id: org, source: "github:acme" };
  const later = (ms) => new Date(Date.now() + ms).toISOString();

  // Activity in both organizations; only the configured organization's reaches the integrations.
  await failingCollection(org);
  await failingCollection(other);
  await sweep(null, org);
  await sweep(null, other);
  await upload(org, "ACCESS_RETAINED", later(0));
  const { id } = await proposeRemoval(alice, { employee: "E7", system: "github", source: "github:acme", reason: "left the company" });

  let results = await runIntegrations(org, configs);
  assert.ok(results.every((r) => !r.error), JSON.stringify(results));
  for (const events of [mock.state.splunk.map((e) => e.event), mock.state.sentinel.map((e) => ({ organization: e.Organization, action: e.Action, id: e.EventId }))]) {
    assert.ok(events.length >= 3);
    assert.ok(events.every((e) => e.organization === org), "no other organization's events");
    assert.ok(events.some((e) => e.action === "removal.proposed"));
    assert.ok(events.some((e) => e.action === "alert.opened"));
    assert.equal(new Set(events.map((e) => e.id)).size, events.length);
  }
  const proposed = mock.state.splunk.find((e) => e.event.action === "removal.proposed").event;
  assert.equal(proposed.details.account, "sam-roe");
  assert.equal(proposed.details.reason, undefined, "free-text reasons are not forwarded");
  assert.match(proposed.vault.entryHash, /^[0-9a-f]{64}$/);
  assert.equal(mock.state.snow.size, 2, "one incident for the alert and one for the removal");
  assert.equal(mock.state.jira.size, 2);
  const removalIssue = [...mock.state.jira.values()].find((i) => i.fields.summary.includes("approve access removal"));
  assert.match(removalIssue.fields.summary, /E7/);
  const removalIncident = [...mock.state.snow.values()].find((i) => i.short_description.includes("approve access removal"));
  assert.match(removalIncident.description, /https:\/\/complyos\.example\.com\/leavers/);

  // Nothing new: nothing is sent again.
  const before = { splunk: mock.state.splunk.length, sentinel: mock.state.sentinel.length };
  results = await runIntegrations(org, configs);
  assert.deepEqual(results.map((r) => r.sent), [0, 0, 0, 0]);
  assert.deepEqual({ splunk: mock.state.splunk.length, sentinel: mock.state.sentinel.length }, before);

  // A crash after creating a ticket but before recording it does not create a second one.
  await pool.query("DELETE FROM integration_tickets WHERE organization_id=$1 AND integration='servicenow' AND subject_kind='collection_alert'", [org]);
  await runIntegrations(org, configs);
  assert.equal(mock.state.snow.size, 2);

  // Approval is commented; verification closes the tickets.
  await decideRemoval(bob, { id, decision: "approve" });
  await runIntegrations(org, configs);
  assert.match(removalIncident.work_notes_log.at(-1), /Approved by bob/);
  assert.match(removalIssue.comments.at(-1), /Approved by bob/);
  await leaseRemoval(executor);
  await completeRemoval(executor, { id, outcome: "executed" });
  assert.deepEqual(await upload(org, "NO_ACCESS", later(2000)), { verified: 1, reopened: 0 });

  // Splunk is down: its events wait, it backs off, and nothing is lost when it recovers.
  mock.state.fail["/services/collector"] = 503;
  results = await runIntegrations(org, configs);
  assert.match(results.find((r) => r.id === "splunk").error, /HTTP 503/);
  assert.equal(removalIncident.state, "6", "ServiceNow incident resolved");
  assert.match(removalIncident.close_notes, /Verified/);
  assert.equal(removalIssue.fields.status.statusCategory.key, "done");
  assert.equal((await runIntegrations(org, configs)).find((r) => r.id === "splunk").skipped, "backing off after errors");
  delete mock.state.fail["/services/collector"];
  await runIntegrations(org, configs, { force: true });
  const actions = mock.state.splunk.map((e) => e.event.action);
  for (const a of ["removal.approved", "removal.leased", "removal.executed", "removal.verified"]) assert.ok(actions.includes(a), a);

  // Alert recovery closes its tickets and reaches the SIEMs.
  await pool.query("UPDATE collection_alerts SET resolved_at=now() WHERE organization_id=$1 AND resolved_at IS NULL", [org]);
  await runIntegrations(org, configs, { force: true });
  assert.ok(mock.state.splunk.some((e) => e.event.action === "alert.resolved"));
  assert.ok([...mock.state.snow.values()].every((i) => i.state === "6"));
  assert.ok([...mock.state.jira.values()].every((i) => i.fields.status.statusCategory.key === "done"));

  // Status for the app, scoped to the organization.
  const status = await integrationStatus(org);
  assert.deepEqual(status.map((s) => [s.id, s.consecutive_failures, s.open_tickets]),
    [["jira", 0, 0], ["sentinel", 0, 0], ["servicenow", 0, 0], ["splunk", 0, 0]]);
  assert.deepEqual(await integrationStatus(other), []);

  // The integration role sees one organization and only the forwarded columns.
  await organizationTransaction("integration", other, async (db) => {
    for (const table of ["evidence_ledger", "collection_alerts", "integration_status", "integration_tickets"])
      assert.equal((await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE organization_id=$1`, [org])).rows[0].n, 0, table);
  });
  await assert.rejects(organizationTransaction("integration", org, (db) => db.query("SELECT reason FROM access_removals")), { code: "42501" });
  await assert.rejects(organizationTransaction("integration", org, (db) => db.query("UPDATE evidence_ledger SET seq=seq")), { code: "42501" });

  // A SIEM added later with history disabled starts from now.
  const fresh = loadIntegrations("/cfg2.json", (f) => (f === "/cfg2.json"
    ? JSON.stringify({ integrations: [{ ...doc.integrations[0], id: "splunk-new", history: false }] }) : mockSecrets[f]));
  const count = mock.state.splunk.length;
  assert.deepEqual((await runIntegrations(org, fresh)).map((r) => r.sent), [0]);
  assert.equal(mock.state.splunk.length, count);

  const { rows } = await pool.query("SELECT label FROM public.metrics_snapshot() WHERE metric='integrations_failing'");
  assert.deepEqual(rows.map((r) => r.label).sort(), ["jira", "sentinel", "servicenow", "splunk"]);
});
