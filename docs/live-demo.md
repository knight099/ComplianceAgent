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
