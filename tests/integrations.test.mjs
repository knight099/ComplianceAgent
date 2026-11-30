import test from "node:test";
import assert from "node:assert/strict";
import { loadIntegrations, validateIntegration, siemClient, ticketClient, correlationKey } from "../lib/integrations.mjs";
import { removalTicket, removalUpdate, alertTicket } from "../lib/integration-sync.mjs";
import { startMocks, mockSecrets, mockConfig } from "./helpers/integration-mocks.mjs";

const read = (f) => {
  if (f === "/cfg.json") return JSON.stringify(current);
  if (!(f in mockSecrets)) throw Error("ENOENT " + f);
  return mockSecrets[f];
};
let current;

test("configuration is validated and secrets only come from files", () => {
  current = mockConfig("https://example.invalid");
  const all = loadIntegrations("/cfg.json", read);
  assert.deepEqual(all.map((c) => c.type), ["splunk", "sentinel", "servicenow", "jira"]);
  assert.equal(all[0].token, "hec-token");
  assert.equal(all[3].api, 3);
  assert.throws(() => validateIntegration({ type: "splunk", url: "https://s", token: "x" }, read), /put the token in a file/);
  assert.throws(() => validateIntegration({ type: "splunk", url: "http://splunk.example.com", tokenFile: "/secrets/hec" }, read), /https/);
  assert.throws(() => validateIntegration({ type: "splunk", url: "https://u:p@splunk.example.com", tokenFile: "/secrets/hec" }, read), /without credentials/);
  assert.throws(() => validateIntegration({ ...current.integrations[1], ruleId: "my-rule" }, read), /immutable ID/);
  assert.throws(() => validateIntegration({ type: "jira", url: "https://x.atlassian.net", project: "sec", tokenFile: "/secrets/jira" }, read), /project key/);
  assert.throws(() => validateIntegration({ type: "jira", url: "https://x.atlassian.net", project: "SEC", tokenFile: "/secrets/missing" }, read), /ENOENT/);
  assert.throws(() => validateIntegration({ type: "pagerduty" }, read), /type must be/);
  assert.equal(validateIntegration({ type: "jira", url: "https://jira.corp.example", project: "SEC", tokenFile: "/secrets/jira-pat" }, read).api, 2);
  current = { integrations: [current.integrations[0], { ...current.integrations[0] }] };
  assert.throws(() => loadIntegrations("/cfg.json", read), /used twice/);
  current = { integrations: [{ ...mockConfig("https://e.invalid").integrations[0], enabled: false }] };
  assert.deepEqual(loadIntegrations("/cfg.json", read), []);
  assert.deepEqual(loadIntegrations("", read), []);
});

test("Splunk and Sentinel receive events; the Entra token is cached", async (t) => {
  const mock = await startMocks();
  t.after(mock.close);
  current = mockConfig(mock.base);
  const [splunk, sentinel] = loadIntegrations("/cfg.json", read);
  const event = { id: "org:vault:1", time: "2026-11-30T10:00:00.000Z", organization: "org", category: "access_removal", action: "removal.proposed",
    severity: "medium", actor: "alice", subject: "r1", details: { system: "github" }, vault: { seq: 1, entryHash: "ab" } };
  await siemClient(splunk).send([event, { ...event, id: "org:vault:2" }]);
  assert.equal(mock.state.splunk.length, 2);
  assert.deepEqual(mock.state.splunk[0], { time: 1796032800, source: "complyos", sourcetype: "complyos:event", index: "compliance", event });
  const client = siemClient(sentinel);
  await client.send([event]);
  await client.send([event]);
  assert.equal(mock.state.tokens, 1);
  assert.deepEqual(mock.state.sentinel[0], { TimeGenerated: event.time, EventId: "org:vault:1", Category: "access_removal", Action: "removal.proposed",
    Severity: "medium", Organization: "org", Actor: "alice", Subject: "r1", Details: { system: "github" }, VaultSeq: 1, EntryHash: "ab" });
  await assert.rejects(siemClient({ ...splunk, token: "wrong" }).send([event]), (e) => e.status === 403 && /HTTP 403/.test(e.message));
});

test("ServiceNow and Jira tickets: find by correlation key, create, comment, close", async (t) => {
  const mock = await startMocks();
  t.after(mock.close);
  current = mockConfig(mock.base);
  const [, , snowConfig, jiraConfig] = loadIntegrations("/cfg.json", read);
  const key = correlationKey("org", "access_removal", "r1");
  assert.match(key, /^complyos-[0-9a-f]{24}$/);
  const content = { summary: "ComplyOS: approve access removal", description: "line one\nline two", severity: "medium" };

  const snow = ticketClient(snowConfig);
  await snow.check();
  assert.equal(await snow.find(key), null);
  const inc = await snow.create(key, content);
  assert.equal(inc.number, "INC1000");
  assert.deepEqual(await snow.find(key), inc);
  await snow.comment(inc.ref, "Approved by bob.");
  await snow.close(inc.ref, "Verified.");
  const rec = mock.state.snow.get(inc.ref);
  assert.equal(rec.assignment_group, "Security");
  assert.equal(rec.correlation_display, "ComplyOS");
  assert.equal(rec.state, "6");
  assert.equal(rec.close_notes, "Verified.");
  assert.deepEqual(rec.work_notes_log, ["Approved by bob.", "Verified."]);

  for (const variant of [jiraConfig, { ...jiraConfig, api: 2, email: undefined, token: undefined, bearer: "jira-pat" }]) {
    const jira = ticketClient(variant);
    await jira.check();
    const k = correlationKey("org", "collection_alert", "v" + variant.api);
    const issue = await jira.create(k, content);
    assert.deepEqual(await jira.find(k), issue);
    const stored = mock.state.jira.get(issue.ref);
    assert.deepEqual(stored.fields.labels, ["complyos", k]);
    assert.equal(typeof stored.fields.description, variant.api === 3 ? "object" : "string");
    await jira.close(issue.ref, "Resolved.");
    assert.equal(stored.fields.status.statusCategory.key, "done");
    assert.deepEqual(stored.comments, ["Resolved."]);
    await jira.close(issue.ref, "Again."); // already done: comment only, no error
  }
  const archive = ticketClient({ ...jiraConfig, doneTransition: "Archive" });
  const open = await archive.create(correlationKey("org", "collection_alert", "x"), content);
  await assert.rejects(archive.close(open.ref, "x"), /No transition to Archive/);
  await assert.rejects(ticketClient({ ...snowConfig, password: "bad" }).check(), /HTTP 401/);
});

test("ticket text names the person only when identifiers are allowed", () => {
  const r = { id: "r1", employee: "E1001", account: "jlee", system: "github", source: "github:acme", action: "github.remove_member",
    proposer: "alice", approver: "bob", state: "approved", attempts: 1, approval_expires_at: "2026-12-01T10:00:00Z" };
  assert.match(removalTicket(r, true).summary, /E1001/);
  const hidden = removalTicket(r, false);
  assert.doesNotMatch(hidden.summary + hidden.description, /E1001|jlee/);
  assert.match(removalUpdate(r), /Approved by bob/);
  assert.match(removalUpdate({ ...r, state: "verified" }), /Verified/);
  assert.match(alertTicket({ source: "finance", condition: "freshness", detail: "Overdue", opened_at: "2026-11-30T10:00:00Z" }).summary, /finance: data is out of date/);
});

test("the shipped example file and Sentinel template are valid", async () => {
  const { readFileSync } = await import("node:fs");
  const read = (f) => (f.startsWith("/etc/complyos/") ? "secret-value" : readFileSync(f));
  assert.deepEqual(loadIntegrations("deploy/integrations/example.json", read).map((c) => c.id), ["splunk", "sentinel", "servicenow", "jira"]);
  const arm = JSON.parse(readFileSync("deploy/integrations/sentinel-dcr.json", "utf8"));
  const dcr = arm.resources.find((r) => r.type === "Microsoft.Insights/dataCollectionRules");
  const table = arm.resources.find((r) => r.type === "Microsoft.OperationalInsights/workspaces/tables");
  assert.deepEqual(Object.keys(dcr.properties.streamDeclarations), ["Custom-ComplyOS_CL"]);
  // Every column the client sends exists in the stream declaration and the table.
  const sent = ["TimeGenerated", "EventId", "Category", "Action", "Severity", "Organization", "Actor", "Subject", "Details", "VaultSeq", "EntryHash"];
  assert.deepEqual(dcr.properties.streamDeclarations["Custom-ComplyOS_CL"].columns.map((c) => c.name), sent);
  assert.deepEqual(table.properties.schema.columns.map((c) => c.name), sent);
});
