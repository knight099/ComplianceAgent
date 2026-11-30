# Live demo · Verify access after offboarding

**Audience question:** Can a former employee still read payroll, and how can the security team prove the grant was removed?

Allow five minutes after setup. The launcher creates a synthetic HR record for EMP104, an empty payroll table and a real PostgreSQL SELECT grant. The dashboard, collector, approval API and executor use their normal application paths. No customer systems or model credentials are needed.

## Prepare the presenter machine

Use Linux or macOS with Bash, Node.js 24, npm, curl, OpenSSL and PostgreSQL 17 server tools. Run as a regular user so PostgreSQL can initialize a private cluster. From the repository root:

```sh
npm ci
npm run build
./scripts/demo/start.sh
```

If the launcher cannot find the server tools, set `PG_BIN` to the directory containing `initdb` and `pg_ctl`. The app listens on loopback port 3100. Set `DEMO_PORT` to choose another free port. Leave this terminal open during the presentation.

Open two separate browser profiles. In each, visit `http://127.0.0.1:3100/api/v1/access-reviews` to sign in, then visit `http://127.0.0.1:3100/operations`. Use **investigator** in the first profile and **approver** in the second. Read each generated password privately from the corresponding file printed by the launcher. Use the printed port if you changed it.

## Present the workflow

| Step | Presenter action | What the audience can verify |
| --- | --- | --- |
| 1. Find the access | In the investigator profile, open **Personal-data access reviews** and expand **EMP104 · public.salaries · EXCESS_ACCESS**. | HR marks EMP104 as terminated. PostgreSQL still grants the mapped role permission to read the payroll table. This checks permission without reading anyone’s salary. |
| 2. Scope the change | Click **Propose removing direct SELECT from payroll_reader**. | The proposal identifies one privilege, one database role and one table. The grant still exists. |
| 3. Approve | In the approver profile, click **Refresh reviews**, expand the pending proposal and click **Approve grant removal**. | A second named operator approves the exact change. |
| 4. Execute | Click **Queue approved removal**. Leave the launcher running. | The executor picks up the queued operation and removes the grant in the disposable payroll database. |
| 5. Verify | After a few seconds, click **Refresh reviews**. Expand the proposal if needed. | **Execution · verified removed** and **Verified closed · EMP104 · public.salaries** appear after a separate read-only collector checks the source again. |

![Operations showing the verified closure after the read-only collector checked the payroll grant](images/demo-verification.png)

Press **Ctrl-C** in the launcher terminal when finished. It stops this app and removes this run’s database and credentials. Restart the launcher to rehearse with a fresh open finding and new passwords.

## Demo scope

This walkthrough demonstrates personal-data access review against a reviewed company policy, incident handling, two-person remediation and independent verification for a direct PostgreSQL SELECT grant. Its evidence covers the selected role and table. It does not establish organization-wide or legal compliance.

Saviynt approval history, Entra identity corroboration, Intune laptop posture and customer-configured AI summaries have separate setup requirements. Automatic regulation ingestion, SOP-to-audit checklist generation and a single audit across every enterprise connection remain roadmap work. [Enterprise connections](../README.md#enterprise-connections) · [Implementation plan](implementation-plan.md)

## Five-minute organization audit

Before the meeting, build and start the launcher above. Sign in once per profile and leave the investigator on `/demo` and the approver on `/operations`. Reset the launcher between presentations. The organization audit page is enabled by the local demo launcher.

| Time | Show | What to say |
| --- | --- | --- |
| 0:00–0:40 | Choose **Use example documents**, or upload the SOP and regulatory extracts together as TXT or Markdown. | “The company decides which clauses apply. We can trace each proposed check to a line in those documents.” |
| 0:40–1:20 | Click **Generate audit plan** and expand a document reference. | “The planner recognizes payroll access, public file sharing and laptop encryption. Each check names the evidence needed and who can supply it.” |
| 1:20–2:05 | Select the three sources and approve the scope. | “The database owner supplies payroll permissions. A Microsoft 365 admin would scope files and sharing permissions, and IT would supply laptop inventory. The latter two inputs are synthetic exports for this presentation.” |
| 2:05–2:45 | Show the audit report and download the JSON. | “Payroll access remains. A publicly shared file contains an email and phone pattern. One laptop lacks encryption and another lacks evidence. The report shows categories without reproducing personal values.” |
| 2:45–4:10 | Open **Operations**. Propose removing the direct grant. Switch to the approver profile, refresh, approve and queue removal. | “A named second operator approves the specific database change.” |
| 4:10–5:00 | Refresh reviews until the incident shows **Verified closed**. | “The read-only collector checked the database again. The file and laptop issues remain for their administrators.” |

**Planner modes.** The offline walkthrough maps matching lines to three supported controls using local rules. To show actual model participation, configure the approved OpenAI-compatible endpoint and model through `AI_ENDPOINTS` and `AI_MODELS` as described in the [operator guide](operator-guide.md#connect-your-own-model). Before starting the launcher, set `DEMO_AI_PROVIDER` and `DEMO_AI_MODEL` to the corresponding configured names and supply `DEMO_AI_KEY` privately if required. The investigator can then generate a **Model-prioritized plan**. Only the fixed control IDs reach the provider. The model orders the requested checks. The interface shows when it uses the local fallback.

**Coverage.** Payroll results come from the latest collected rehearsal review. The file check scans two synthetic text files for email and US-style phone patterns and evaluates their sharing scope. The device check reads three synthetic laptop encryption records. The connection checkboxes authorize those rehearsal inputs locally. Live Microsoft 365 consent, tenant-wide content discovery, endpoint enrollment, PDF parsing and general legal interpretation are outside this walkthrough.


## Fully simulated enterprise presentation

Prepare once with Node.js 24 and `npm ci`. Start `npm run demo:mock` from the repository root and visit `http://127.0.0.1:3100/demo/enterprise`. Open the page before the meeting so the development server finishes compiling. No credentials, database, tenant, paid model or IT enrollment are required. Uploaded extracts and the simulated audit state stay in the current browser session. Use synthetic documents for presentations.

| Time | Presenter cue |
| --- | --- |
| 0:00–0:40 | Show the synthetic organization and open the seeded SOPs. Choose **Generate audit plan**. Each check cites a document and line. |
| 0:40–1:20 | Review evidence requests. Select all eight mock sources and run the audit. An omitted dependency gives the affected check an unknown result. |
| 1:20–2:20 | Show EMP104’s four access paths, the publicly shared file with personal-data patterns, the unencrypted laptop and the laptop missing encryption evidence. Raw personal values are omitted from the findings. |
| 2:20–3:50 | Investigate offboarding. Simulate the investigator proposal and security officer approval. Execute the removal and pause on the one remaining PostgreSQL path. |
| 3:50–4:30 | Retry PostgreSQL. Collect verification evidence to close the scoped offboarding finding. |
| 4:30–5:00 | Show the unresolved file-sharing and laptop findings, the missing device evidence, and the manual handoff. Download the JSON report with its initial findings, latest results and action history. |

The fixture contains 1,000 employee records, 500 files and 800 laptops. Counts are computed from the fixture on each run. Verification rereads simulated source state. The separate live PostgreSQL walkthrough above demonstrates enforcement with two authenticated operators and a real database grant.
