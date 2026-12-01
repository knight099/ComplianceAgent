# SIEM and ticketing integrations

ComplyOS sends its activity to Splunk and Microsoft Sentinel, and opens and updates tickets in ServiceNow and Jira. The collection monitor delivers everything every minute. Nothing is needed on the relay.

| System | What it receives |
| --- | --- |
| **Splunk** (HTTP Event Collector) | Every evidence-vault entry and every collection alert opened or resolved. |
| **Microsoft Sentinel** (Azure Monitor Logs Ingestion API) | The same events, in a `ComplyOS_CL` table. |
| **ServiceNow** (Table API, `incident` by default) | One ticket per open collection alert and one per access removal. Each change is added as a work note, and the ticket is resolved at the end. |
| **Jira** (Cloud or Data Center) | Same as ServiceNow, as issues with comments, moved to Done at the end. |

Vault entries include evidence uploads, access removals and their execution attempts, approvals, administrative changes, AI requests, incident activity and retention deletions.

## What is sent

**SIEM events.** Each event has:
- an ID that stays the same if it is sent again;
- time, organization, category, action and severity;
- who did it, and what it applies to;
- a few details;
- the vault sequence number and entry hash, so you can match the event against the signed vault.

The details are limited to:
- for removals: employee ID, system, account, action, state, proposer and approver;
- for AI requests: model, mode and outcome.

Free-text notes, removal reasons, evidence contents and secrets are never sent.

**Tickets.** Each ticket has:
- a summary and the steps;
- the employee ID and account (to leave them out, set `"identifiers": false`);
- a link to ComplyOS when `PUBLIC_URL` is set.

Removal tickets follow the removal:
1. Opened when the removal is proposed.
2. A note at each step: approved, started, executed, failed, reopened.
3. Closed when the removal is verified, rejected or expired.

Alert tickets close when ComplyOS sees the source recover.

**Reliability.**
- What was delivered is recorded in the database, so a restart continues where it stopped.
- SIEM delivery is at least once: deduplicate on `EventId`.
- Before creating a ticket, ComplyOS searches for an existing one by a correlation key: `correlation_id` in ServiceNow, a label in Jira. A crash never opens a second ticket.
- When a system is down, ComplyOS retries after 1, 2, 4… up to 60 minutes. Nothing is lost.
- Only the active monitor delivers.

## Set up

1. On the server, create `deploy/integrations/integrations.json` from [`example.json`](../deploy/integrations/example.json). Keep only the systems you use.
2. Put each secret in its own file in the same folder. Then make the folder readable by the container user:
   ```sh
   cd deploy/integrations
   printf '%s' 'the-token' > splunk-hec-token
   sudo chown 1000 splunk-hec-token && chmod 400 splunk-hec-token
   ```
   Inline secrets are refused. Only files are accepted.
3. Add the setting to `.env` and restart the monitor:
   ```sh
   echo "INTEGRATIONS_FILE=/etc/complyos/integrations/integrations.json" >> .env
   docker compose up -d collection-monitor
   ```
4. Test the connections, then deliver once:
   ```sh
   docker compose exec collection-monitor node scripts/integrations.mjs check
   docker compose exec collection-monitor node scripts/integrations.mjs run
   ```
   `check` sends one test event to each SIEM and checks ticket access. `status` prints delivery status.

**Integrations → SIEM and ticketing** shows, for each integration:
- what was delivered;
- the last success;
- the open tickets;
- the last error, if any.

The metrics endpoint reports `complyos_integrations_failing` and `complyos_integration_backlog_seconds`.

**Hosted customers.** Each customer has its own folder, `<hosted root>/tenants/<name>/integrations`, mounted only into that customer's monitor.

Every setting:

| Setting | Applies to | Meaning |
| --- | --- | --- |
| `id` | all | Your name for the integration (lowercase). Delivery progress is kept per `id`. |
| `enabled` | all | `false` turns it off without deleting it. |
| `history` | Splunk, Sentinel | `true` (default) sends all earlier vault entries the first time. `false` starts from now. |
| `subjects` | ServiceNow, Jira | `collection_alert`, `access_removal`, or both (default). |
| `identifiers` | ServiceNow, Jira | `false` leaves employee IDs and accounts out of tickets. |
| `extraFields` | ServiceNow, Jira | Extra fields set on new tickets, for example `{"category": "security"}` or `{"priority": {"name": "High"}}`. |

## Splunk

1. In Splunk, go to **Settings → Data inputs → HTTP Event Collector**.
2. Create a token. Give it an allowed index such as `compliance`.
3. Configure:
   - `url`: the HEC address, for example `https://splunk.example.com:8088`.
   - `tokenFile`: the file holding the token.
   - `index` (optional).
   - `sourcetype` (optional, default `complyos:event`).
4. Search, for example:
   ```
   index=compliance sourcetype="complyos:event" category=access_removal | table _time action subject details.state actor
   ```

## Microsoft Sentinel

[`sentinel-dcr.json`](../deploy/integrations/sentinel-dcr.json) creates the `ComplyOS_CL` table, a data collection endpoint and a data collection rule:

```sh
az deployment group create -g <resource-group> --template-file deploy/integrations/sentinel-dcr.json \
  --parameters workspaceName=<sentinel-workspace>
```

The output gives `endpoint` and `ruleId`.

1. Register an application in Microsoft Entra ID and create a client secret.
2. Let the application send data:
   ```sh
   az role assignment create --assignee <application-client-id> --role "Monitoring Metrics Publisher" --scope <ruleResourceId>
   ```
3. Configure:
   - `tenantId` and `clientId`;
   - `clientSecretFile`: the file holding the client secret;
   - `endpoint` and `ruleId` from the deployment output;
   - `stream`: `Custom-ComplyOS_CL`.
   For government clouds, also set `authority`.
4. Query, for example:
   ```kusto
   ComplyOS_CL | where Category == "access_removal" | project TimeGenerated, Action, Subject, Actor, Details
   ```

## ServiceNow

1. Create an integration user with the `itil` role. Untick *Web service access only* if you want to log in as that user.
2. Configure:
   - `url`;
   - `username` and `passwordFile`;
   - `table` (default `incident`);
   - `assignmentGroup` (a group name or sys_id).
3. Set `resolveFields` to the closing values your instance requires. The default is `{"state": "6", "close_code": "Solution provided"}`, which resolves the incident. If your instance uses OAuth, put the bearer token in `tokenFile` instead of username and password.

Tickets carry `correlation_display = ComplyOS`, which you can filter on.

## Jira

**Jira Cloud.**
1. Create an API token for a bot account.
2. Configure:
   - `email` and `tokenFile`;
   - `project`: the project key;
   - `issueType` (default `Task`).

**Jira Data Center.** Put a personal access token in `tokenFile` and leave out `email`. ComplyOS uses REST API v3 for `*.atlassian.net` and v2 otherwise. To choose yourself, set `api`.

Issues get the label `complyos` plus a correlation label. They close through the first transition into a *Done* status. To use another transition, set `doneTransition` to its name.

## Signed webhook

The existing signed webhook (`ALERT_WEBHOOK_URL`) still works for other tools such as Slack, PagerDuty or your own receiver. See the [read-only pilot guide](read-only-pilot.md#deliver-transitions-to-an-approved-webhook).
