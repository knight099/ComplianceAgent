# ComplyOS operator guide

Run commands from the repository root. For the Docker quick start, see the [README](../README.md#start-locally).

## Run without Docker

Use Node.js 24 and PostgreSQL 16 or newer. In an administrative shell, set `DATABASE_URL` to the schema owner's connection string. The owner needs permission to create roles and grant membership. Set `APP_DB_PASSWORD` and `WORKER_DB_PASSWORD` to distinct secrets and run:

```sh
npm ci
node scripts/migrate.mjs --provision-runtime
```

Start the services in separate environments. Give each process its own `DATABASE_URL`, pointing to the same database. Supply administrative credentials only to the migration and identity administration commands.

| Process | Database username | Other settings | Command |
|---|---|---|---|
| Application | `complyos_app` | Set `OPERATOR_PASSWORD` and `RELAY_TOKEN` for shared authentication. | `npm run build && npm start` |
| Collection monitor | `complyos_worker` | Set `COMPLYOS_MONITOR_ORGANIZATION` when monitoring a named organization. | `node scripts/collection-monitor.mjs` |

Open [Operations](http://localhost:3000/operations). If your DBA manages logins independently, `node scripts/migrate.mjs` still applies only the schema. The [runtime grants](../scripts/provision-runtime.sql) list the permissions each login needs.

## Run a read-only collection

On a host that can reach the database being checked, install Node.js 24 and open the repository directory. Use a read-only account on the source PostgreSQL database (version 16 or newer). For a relay on the same machine as the control plane, use these settings. Set `RELAY_TOKEN` in this shell to the value you gave Compose, or use the named relay credential if you enabled named authentication. Replace the source connection string with your own. Remote relays require an HTTPS control-plane URL.

```sh
npm ci
export CONTROL_URL=http://127.0.0.1:3000
export SOURCE_DATABASE_URL='postgresql://readonly_user:password@db.example.org:5432/payments'
export RELAY_TOKEN='replace_with_your_relay_upload_token'
```

Save an HR extract and reviewed identity mappings in this JSON shape:

```json
{
  "source": "payments-primary",
  "hrRevision": "hr-export-2026-11-24-01",
  "hrObserved": "2026-11-24T09:00:00Z",
  "resources": [["customer", "identity_records"]],
  "employees": [{"id":"employee-105","status":"terminated","role":"analyst_105"}]
}
```

Run `node relay/run.mjs /secure/path/hr-scope.json`. A successful upload prints `Acknowledged` and a count. Refresh Operations to see the source and collection time. Replace all sample identifiers and use the actual extract timestamp. Include active employees in the mapping so shared-role ambiguity is visible. Use a unique source name per database and scope. Keep the HR extract, connection strings and shared secrets outside version control.

### Collect from HR CSV and Entra ID

Run `node relay/run.mjs /secure/employees.csv /secure/scope.json`. The CSV contains one row per employee, including active employees. Map the headers in the scope file and supply the revision and observation time of that specific export.

```csv
Worker ID,Employment status,Database role
00105,terminated,analyst_105
00106,active,
```

```json
{
  "source": "payments-primary",
  "hrRevision": "export-42",
  "hrObserved": "2026-11-24T09:00:00Z",
  "resources": [["customer", "identity_records"]],
  "columns": {"id": "Worker ID", "status": "Employment status", "role": "Database role"}
}
```

IDs and role names retain their original spelling and leading zeros. Status values are `active` and `terminated`. A blank role represents a missing mapping. Shared roles produce unknown findings for affected terminated employees.

Append `--entra` to either the JSON or CSV collection command to require directory corroboration. Supply a current Microsoft Graph access token for the source tenant through `ENTRA_ACCESS_TOKEN` with read access to directory users and their `employeeId` property (for example, application permission `User.Read.All` with administrator consent). The relay pages through public-cloud Microsoft Graph users and matches HR IDs exactly against `employeeId`. Only matching account IDs and match evidence for assessed employees enter the report. Duplicate matches, missing matches and incomplete directory reads yield `UNKNOWN`. The database role still comes from the reviewed HR mapping. The caller handles token acquisition and renewal.

### Review access against a company SOP

Set `SOURCE_DATABASE_URL` to the read-only database connection. Supply the current `businessRole` separately from the PostgreSQL `role` for each active employee in the HR JSON. For CSV, set `columns.businessRole` in the scope file to the corresponding HR column. A transfer is represented by the employee's new business role.

Supply an owner-reviewed policy file. This example classifies one table and records explicit read expectations for two roles. The source must match the HR scope.

```json
{
  "id": "KYC-ACCESS",
  "version": "3",
  "source": "payments-primary",
  "reference": "Access SOP section 4",
  "reviewer": "Lending data owner",
  "datasets": [{
    "resource": ["customer", "identity_records"],
    "classification": "restricted-personal-data",
    "roles": {"Lending": "read", "Marketing": "none"}
  }],
  "exceptions": []
}
```

```sh
umask 077
node relay/access-report.mjs policy.json /secure/hr-scope.json > /secure/review.json
# CSV alternative, with directory corroboration
node relay/access-report.mjs policy.json /secure/employees.csv /secure/scope.json --entra > /secure/directory-review.json
```

Open **Reports** in the overview and select the generated file. The report contains employee IDs, role names and grant paths. It is a local point-in-time artifact. Each row compares scoped PostgreSQL SELECT privileges with the reviewed role expectation. Unknown roles or datasets yield insufficient evidence. Terminated employees are expected to have no read grant on covered datasets. An active exception may permit a read grant for a named employee and business role on a specific resource. Each exception records `employeeId`, `businessRole`, `resource`, `approver`, `reference`, and ISO timestamps `from` (inclusive) and `until` (exclusive).

Collection uses one read-only PostgreSQL catalog snapshot and the existing 24-hour HR freshness window. The report includes bounded table-grant paths when available. A column-level grant can yield a positive read result without a table-grant path. These observations describe catalog privileges. Row-level restrictions, actual reads and regulatory conclusions require additional evidence.

### Recover interrupted uploads

Each collection commits its assessment to an encrypted local SQLite queue before uploading. If the service is unavailable or returns an invalid receipt, the relay exits with an error and retains the assessment. The next collection retries pending reports for the same control-plane origin. To retry independently of collection, run `node relay/run.mjs --flush` with the original control URL, relay token and spool directory. Schedule this command with the host service manager for unattended retries.

Set `RELAY_SPOOL_DIR` to persistent storage accessible only to the relay service account. Its default is `.data/relay` relative to the working directory. Preserve both the database and the adjacent 0600 encryption key across restarts. A local administrator with both can decrypt queued data. Reports retain their original IDs and collection times across delivery attempts; the control plane deduplicates repeated submissions by ID.

## Reading an assessment

* **RETAINED** indicates a PostgreSQL role with SELECT privilege on at least one column, directly, through inheritance or through an available SET ROLE. Evidence identifies the mapped employee, accessible roles, applicable table ACL grantees, resource, HR revision, policy and collection time.
* **NO_SCOPED_GRANT** indicates a negative privilege check on the specified table. The result covers database privileges. Actual login, network access, row-level policies, delegated functions, views and application access require separate evidence.
* **UNKNOWN** identifies missing or ambiguous mappings, a missing relation or role, stale HR evidence or a collection failure. The dashboard flags assessments older than 24 hours.

The relay queries PostgreSQL catalogs and does not read table contents or modify privileges. This implementation is for one organization per deployment. Separate databases, ingestion credentials and operator credentials are required for independent organizations. OIDC, per-relay PKI and approved remediation are future work.

## Teams: each team connects and checks its own systems

Departments usually own their own systems: IT the laptops and the endpoint manager, HR the payroll database and HR system, Engineering GitHub. ComplyOS follows that.

- **Administrators** create teams in **Settings → Teams**, choose each person's role in a team (*manager* or *member*), and can move a system between teams.
- **Team managers** use **My teams** to connect their team's systems: databases, GitHub, AWS, Entra ID, Microsoft 365. They can also enroll their team's laptops. They don't need to be organization administrators. A system they connect belongs to their team from the start. The relay settings they receive use credential references, so the system's credentials stay in the team's own secret store.
- **Team members** see the compliance of their own team's systems:
  - in **My teams**: open problems, removals in progress, and systems not reporting;
  - in People, Operations, the data map, laptop scans and access history: only their team's systems.
  They can request removals only on their own team's systems.
- **Administrators, and people who are in no team**, see the whole organization, as before.

Every team change is recorded in Settings history and the evidence vault: creating a team, changing membership, assigning a system, connecting for a team.

API: `GET /api/v1/teams` returns each visible team's compliance. `POST /api/v1/teams` accepts `create_team`, `set_member` and `assign_source` (administrators), and `connect` and `enroll` (team managers).

## Keep system credentials in your own account

ComplyOS never receives, stores or logs the credentials for your systems:
- database logins;
- GitHub, Entra, Microsoft 365 and Intune tokens;
- AWS access;
- ManageEngine, Zoho and Saviynt keys.

Only the relay uses them, inside your network. Instead of putting a credential in a relay setting, put a **reference** to where you keep it:

| Reference | Read from | Relay host needs |
| --- | --- | --- |
| `aws-sm:complyos/payroll-reader#url` | AWS Secrets Manager. `#url` picks a field of a JSON secret. | An AWS identity allowed `secretsmanager:GetSecretValue` on that secret |
| `azure-kv:contoso-kv/entra-reader` | Azure Key Vault | `az login` (managed identity) with *get* permission on secrets |
| `vault:secret/data/complyos/github#token` | HashiCorp Vault (KV v2) | `VAULT_ADDR` (https) and `VAULT_TOKEN` or `VAULT_TOKEN_FILE` |
| `gcp-sm:my-project/github-reader` | Google Secret Manager | `gcloud` signed in with access to the secret |
| `local:payroll-db` | The relay host's encrypted store | Nothing else |
| `file:/run/secrets/github` / `env:OTHER_VAR` | A file or another variable | File readable only by the relay's service account |

For example:

```sh
SOURCE_DATABASE_URL=aws-sm:complyos/payroll-reader#url GITHUB_TOKEN=vault:secret/data/complyos/github#token \
  node relay/run.mjs …
```

The relay reads each reference when the command starts, inside your network, and keeps the value in memory only for that run. Error messages name the reference, never the value. The Go relay takes the same references in a job's `tokenRef` field.

**The relay host's encrypted store**, for teams without a secret manager:

```sh
node relay/secrets.mjs set payroll-db            # paste the value; it is not echoed or saved in shell history
node relay/secrets.mjs list                      # names only
node relay/secrets.mjs check local:payroll-db    # reads it and reports only that it worked
```

Values are encrypted with AES-256-GCM. The key is in `/etc/complyos/secret.key` (mode 0600) and the data in `/var/lib/complyos/secrets.enc`; use `COMPLYOS_SECRET_KEY_FILE` and `COMPLYOS_SECRET_STORE` to change the locations. A changed store, or one copied to another host without its key, is refused.

Relay settings that already hold a plain value keep working. Move them to references when you can.

## Manage your organization in Settings

**Settings** (`/admin`) lets an administrator run the organization without the command line. It needs individual sign-in (`AUTH_MODE=named` or `oidc`) and the **admin** role.

**First administrator.** Run once on the server:

```sh
docker compose run --rm migrate node scripts/identity.mjs issue operator your-name admin
```

With OIDC, give the person `"role": "admin"` in the membership configuration instead.

**People.** Invite an operator and choose a role:

- **reviewer:** reads findings and requests removals.
- **analyst:** a reviewer who can also use AI.
- **admin:** an analyst who can also change settings.

Tick **Can approve removals** to make someone an approver. The password is shown once. **Revoke** takes effect on the next request.

**Two administrators for raised rights.** Making someone an admin, or giving them the right to approve removals, takes effect only when a *different* administrator confirms it under **Waiting for a second administrator**. Lowering a role applies at once. Without this rule, one admin could create a second account and approve their own removals.

With a single administrator, the server administrator names the first approver:

```sh
docker compose run --rm migrate node scripts/identity.mjs set-approver operator priya yes
```

With SCIM, approval rights come from your identity provider's roles. You cannot revoke yourself or remove your own admin role. With OIDC, people and roles come from your identity provider.

**Connect a system.** Choose PostgreSQL, GitHub, AWS, Entra ID or Microsoft 365 and enter its identifier: source name, organization, account ID or tenant. ComplyOS creates a read-only relay credential bound to that system and, if you ask, a separate executor credential for approved removals. It shows the exact settings, command and provider permissions to use on the relay host. Each credential is shown once. The table shows each connected system with its relays, executors and last collection.

**Connect systems (Integrations page).** The page opens with a checklist: HR, identity and code, Microsoft 365, databases, laptops. Pick a system: the page shows what ComplyOS reads, the steps to create a read-only credential in that system's own console, and the fields to fill in. **Connect and run the first check** saves it and runs the check at once, so you see straight away whether it works (and why not, in plain words: for example "the client secret is wrong or expired"). After that it runs every six hours, and on **Check now**.

| System | What you paste |
| --- | --- |
| Zoho People | Client ID, client secret and a generated code from the Zoho API console (Self Client, scope `ZOHOPEOPLE.forms.READ`); ComplyOS exchanges the code once for a long-lived grant |
| Workday | The JSON link of a custom report, and an Integration System User and password |
| Darwinbox | API address, API key, dataset key, user and password |
| GitHub | Organization name and a fine-grained token with Organization → Members: Read-only |
| Entra ID, Microsoft 365 | Tenant ID, application (client) ID and client secret of an app registration with application permissions (`User.Read.All`; `Sites.Read.All` and `Files.Read.All`), admin-consented. One app can serve both |
| Okta | Okta address and an API token created by a Read-only Administrator |
| PostgreSQL, MySQL, SQL Server | Host, port, database name, read-only user and password (the page shows the SQL to create the login) |

For GitHub, MySQL and SQL Server, add the employee-to-account match on the connection row; people without a match show as unknown. Entra and Okta match people by employee ID.

**Databases inside your network.** When you choose a database, pick how ComplyOS reaches it:

- **Directly**: the database accepts connections from ComplyOS. On the hosted service only public addresses are allowed (allow the addresses shown on the page through the database firewall), and encryption is required. A self-hosted server inside your network (`COMPLYOS_PRIVATE_NETWORK=1`, set by `./setup.sh`) can reach internal addresses.
- **Through a relay**: fill in host, port, database and user, and download the relay. It is a small Docker package pre-set for that database and your account. On any Linux server with Docker that can reach the database, put the password (or a reference to your own vault such as `aws-sm:prod/complyos#password`) in `relay.env` and run `docker compose up -d`. The password never leaves your network, and the relay only connects out over HTTPS.

**Deploy the laptop agent.** Create an installer (Windows, Mac or both, valid for up to a year, optionally limited to a number of laptops). You download one script per platform with a deployment key for your account inside. IT pushes it with the device management it already uses: Microsoft Intune (platform script, run as SYSTEM, 64-bit), ManageEngine Endpoint Central (custom script, run as System), Jamf Pro, Kandji or Mosyle (script run as root). On first run each laptop enrolls itself and gets its own key; it then reports disk encryption and local administrators every hour. The Mac agent needs no Python. **Stop new enrollments** blocks the installer without affecting laptops already enrolled. To uninstall, run the script with `-Uninstall` (Windows) or `uninstall` (Mac).

Set up once on the server:

- `COMPLYOS_SECRET_KEY` (64 hex characters, `openssl rand -hex 32`) encrypts the stored credentials with AES-256-GCM. `./setup.sh` and the hosted tenant script create it, one per customer. **Back it up with the database; without it stored connections cannot be opened.** The key never goes in the database.
- `COMPLYOS_EGRESS_IPS`: this server's outbound addresses, shown to customers to allow through firewalls.

What this changes: a relay never sends your credentials to ComplyOS; a direct connection does, and keeps them encrypted. Use a relay for private databases, or for any system whose credentials must stay inside your network. Every address a direct connection reaches is resolved and checked first, so a name that points at a private address is refused unless the server runs inside your network. A connection whose check reports a read failure (expired token, missing permission) shows **Needs attention** with the reason and retries within the hour. The check runs inside the application process; several replicas share the work through a database lock. Only administrators can create, run or remove connections, and each change is recorded in the settings history.

**Enroll a single laptop (advanced).** Enter the laptop name, optionally the owner's employee ID and folders to scan, and download the enrollment file for IT. The laptop's results then appear on its owner's page in People. Laptop names are per organization. **Revoke** a lost, stolen or returned laptop, and its uploads are refused at once.

**Settings history** records every change: who invited, connected, revoked or enrolled what, and when.

Approver and executor rights granted here work alongside `REMEDIATION_APPROVERS` and `REMEDIATION_EXECUTORS`, which still work. Behind the scenes, the app changes credentials only through database functions limited to the administrator's own organization.

## Single sign-on (SAML) and user provisioning (SCIM)

With SAML, people sign in to ComplyOS through your identity provider, such as Okta, Microsoft Entra ID, Google or Ping. With SCIM, the identity provider creates, updates and deactivates ComplyOS users automatically. When someone leaves your company, their ComplyOS access ends as soon as your identity provider deactivates them.

### Turn on SAML

1. In your identity provider, create a SAML 2.0 application:
   - **Entity ID / Audience:** `https://<your ComplyOS address>/api/saml/metadata`
   - **Reply / ACS URL:** `https://<your ComplyOS address>/api/saml/acs`
   - **Name ID format:** email address
   - **Sign the assertion:** yes (SHA-256)
2. Download the identity provider's signing certificate and note its sign-in URL.
3. Save a config file on the server, for example `/app/.data/saml.json`:

   ```json
   {
     "entryPoint": "https://yourcompany.okta.com/app/xyz/sso/saml",
     "idpIssuer": "http://www.okta.com/xyz",
     "idpCert": "-----BEGIN CERTIFICATE-----\n…\n-----END CERTIFICATE-----",
     "jitRole": null
   }
   ```

   `idpIssuer` (the identity provider's entity ID) is required. Sign-in must start from ComplyOS. To also allow sign-in started from the identity provider's app tile, add `"allowIdpInitiated": true`.

   `jitRole` set to `"reviewer"` or `"analyst"` creates a ComplyOS user the first time someone signs in. Leave it `null` to allow only users who were provisioned through SCIM or invited in Settings.
4. Set `AUTH_MODE=saml`, `SAML_CONFIG_FILE=/app/.data/saml.json` and `PUBLIC_URL=https://<your ComplyOS address>`, then recreate the app.

**What is checked on every sign-in:**
- the identity provider's signature on the assertion;
- the audience;
- the validity window (2 minutes of clock tolerance, assertions at most 10 minutes old);
- that the assertion has not been used before (replays are refused, even across restarts);
- that the user is active in ComplyOS.

After sign-in, ComplyOS issues an 8-hour session cookie (`SESSION_TTL_MINUTES`, HttpOnly, Secure, SameSite=Lax). Changes made with a session cookie must come from ComplyOS itself, which blocks cross-site requests. **Sign out** ends the session.

Relays and executors keep their own credentials. An administrator who was given a password in Settings can still use it as a break-glass account if the identity provider is down.

### Turn on SCIM

1. In **Settings → Single sign-on and user provisioning**, click **Create SCIM token**. The token is shown once.
2. In your identity provider's provisioning settings, enter:
   - **Base URL:** `https://<your ComplyOS address>/scim/v2`
   - **Authentication:** Bearer token, the token from step 1
   - **Unique identifier:** `userName` (email)
3. Map roles with the SCIM `roles` attribute:
   - `reviewer`, `analyst` or `admin`;
   - add `approver` to let someone approve removals.

   Users without a role get `SCIM_DEFAULT_ROLE` (reviewer by default).

ComplyOS supports listing and filtering (`userName eq "…"`), creating, reading, replacing, updating (both Okta-style and Entra-style changes, including `"False"` text values), and deleting users. Deactivating or deleting a user revokes their access and ends their open sessions at once. Users created through SCIM have no password and can only sign in through SAML. Every SCIM change appears in **Settings history** and in the evidence vault.

## Coverage: how much was actually scanned

Every audit opens with "Scanned X of an estimated Y systems" (the audit page, step 3, and the first section of the signed report). The estimate is every laptop and system ComplyOS knows exists: laptops enrolled in ComplyOS, laptops listed by ManageEngine, systems with a relay credential, systems assigned to a team, and anything that ever sent evidence. A laptop counts as covered with encryption evidence from the last 7 days; a data system with a collection from the last 7 days. Known systems that went silent stay in the denominator and are named, so a smaller scan never looks like a cleaner one. Team members see coverage for their own team's systems.

### Canary tests

To prove the scanner finds what it should, plant a test value in a known place and record the place, never the value:

1. Put a valid test identifier (for example a Verhoeff-valid test Aadhaar next to the word "Aadhaar") in a table, a SharePoint library or a file in a scanned laptop folder.
2. On the audit page, open **Canary tests** and record the system, the location (`public.customers`, the library name, or the file as the laptop scan shows it, such as `folder-1/hr/test.xlsx`) and the kind of value (`aadhaar`, `pan`, `card`…).
3. After the next scan of that place the canary shows **Found** or **Missed**. A miss is a blind spot (a sampled-out table, an unreadable file type, a folder outside the scan) and is printed in the audit report.

Analysts and admins record canaries (`POST /api/v1/coverage`); team members only for their team's systems.

## DPDP Rules 2025: safeguards and breaches

The DPDP framework (Reports → Framework coverage) now maps the Rules notified in November 2025 alongside the Act. Confirm the legal mapping with counsel before relying on it.

| Rule | What ComplyOS checks |
| --- | --- |
| 6(1)(a) encryption, masking | Sensitive production columns in clear, S3 buckets without default encryption, unencrypted laptops |
| 6(1)(b) access control | Leaver and database access checks; two-person approval for removals |
| 6(1)(c) logs and monitoring | Coverage (every known system reporting), activity log, evidence vault |
| 6(1)(d) backups, continued processing | Not checked by ComplyOS; attach your own backup and restore evidence |
| 6(1)(e) one-year retention | Gap if any retention period is shorter than 365 days |
| 7 breach intimation | Breach register: the Board's detailed report within 72 hours of discovery |

### Breach register

Operations → Personal data breaches. Record the breach with its discovery time and the affected systems. ComplyOS shows the 72-hour deadline for the Board's report, marks it overdue once passed, and records when the Board and the affected people were told (ComplyOS does not send notices). Each breach shows an **impact estimate** from evidence already collected: rows with confirmed identifiers in production tables (with the 95% interval, rows not people), distinct identifiers on laptops, and public files with personal data. Systems with no evidence are named as unknown. The same estimate for every system, and the register, are in the signed audit report. Analysts and admins use the register (`GET/POST /api/v1/breaches`).

## Run an audit end to end

**Audit** in the sidebar (`/audit`) follows the same six steps as the guided demo, using your real data:

1. **Company policies.** Upload the SOPs and regulatory extracts the audit is based on.
2. **Audit plan.** Review the proposed checks and their policy citations, then click **Approve this plan**. ComplyOS records who approved it and when. It only accepts checks from its catalog, and every citation must match a line of the documents you uploaded, so an edited plan is rejected.
3. **Collect evidence.** Shows every system the plan needs, when it was last collected, and the relay command that collects it. A system counts as collected only when evidence arrived after the plan was approved and is less than 24 hours old. Saviynt is optional.
4. **Findings.** For each check: what is open, what is unknown, and whether all its evidence is in. Details are in Operations.
5. **Fix and verify.** Shows people with open access, removals in progress and verified, and public files with personal data, with links to the People page and Operations.
6. **Report.** Generate the signed PDF for the auditor.

To start the next audit cycle, click **Start a new audit plan**. Earlier plans stay on record.

## Build an audit plan from policies

Open **Policies** (`/audit-plan`), upload up to eight `.txt` or `.md` SOPs or regulatory extracts, and choose a reader:

- **Built-in rules** match keywords for the four supported checks: database access after leaving, directory, cloud and code access after leaving, public file sharing, and laptop encryption.
- **AI** uses a model approved for your organization in `AI_ENDPOINTS` and `AI_MODELS` and needs the analyst role. Before sending, ComplyOS masks email addresses, phone numbers, Aadhaar-style and PAN numbers and API keys. The model can only choose check IDs from the fixed catalog and point to numbered lines. ComplyOS discards anything else and takes each quote from the document, not from the model. If the model fails or replies with something unusable, the built-in rules build the plan and the page says so.

Each proposed check shows the policy lines it comes from and the systems it needs. Lines with no automated check are counted so the compliance team can track them by hand. Download the plan as JSON for review. The same function is available as `POST /api/v1/audit-plans` with `{"docs":[{"name","text"}]}` and optionally `provider`, `model` and `key`.

## Investigate an incident with the AI agent

In **Operations → Excess-access incidents**, expand an incident and use **Investigate**. Choose **Built-in rules** or an approved model. With a model, the agent reads the incident through read-only tools and returns a risk level, findings that cite the evidence they rely on, and recommended next steps. It cannot change anything: recommendations such as *propose removing the direct SELECT grant* still go through the normal two-person approval.

The model sees people and database accounts only as aliases such as `Person-1` and `Account-1`, and never receives incident notes. ComplyOS removes any finding that cites no evidence, and ignores any recommendation outside the fixed list. If the model is unavailable or answers badly, the rule-based investigation is shown, with the reason.

API: `POST /api/v1/access-incidents/investigate` with `{"review","employee","resource"}` and optionally `provider`, `model` and `key`.

### Investigate a person across every system

On a person's page (People), **Investigate across all systems** reads the person's current access in every connected system, their access history, the removals so far, and what sensitive tables the databases they can still read hold. With built-in rules it lists open and unknown systems and recommends next steps. With an approved model, an agent reads the same evidence through read-only tools and must cite each finding. The model sees aliases (Person-1, Account-1, System-1), kinds of access and data categories only, never names, accounts, group names or values; the privacy guard masks again before anything is sent. Recommendations are proposals: removals still need a second person. Team members see only their team's systems. Each run is in the AI activity log (`POST /api/v1/people/investigate`).

## What the AI can and cannot see

Every model call goes through one privacy guard inside the model client. No feature can skip it, and it cannot be turned off.

| Source | What reaches the model | What never reaches the model |
| --- | --- | --- |
| PostgreSQL access reviews | Outcome (for example excess access), expected and observed access level, data classification, number and type of grant paths, freshness | Employee IDs, database role names (replaced by `Person-1`, `Account-1`), table contents, salaries or any row data |
| HR | Employment status (active or terminated), how fresh the HR file is | Names, employee IDs, HR record contents |
| GitHub and AWS IAM | Whether access remains and the kind of access (team membership, active access key, console password, attached policy) | Logins, IAM user names, team, group and policy names, key IDs, AWS account numbers |
| Laptop content scans | Nothing is sent to AI today. The scan itself never collects file contents or matched values. | Files, file names, matched values |
| Policy documents (audit plan) | The policy text, with personal data masked | Emails, phones, Aadhaar, PAN, card numbers, keys and passwords in the text |
| Incident notes | Nothing | Free-text notes are never sent |
| AI summary | Count ranges such as `10-49` | Exact counts, IDs, timestamps |

**The guard masks**, in every message and tool result: email addresses, phone numbers, Aadhaar (checksum-checked), PAN, payment cards (Luhn-checked), US SSN, IBAN, 12-digit account numbers, IP addresses, private keys, AWS keys, GitHub, Slack and JWT tokens, bearer tokens, passwords in connection strings, and `password=` / `api_key=` style values. It also masks every real identifier from the case (employee IDs, roles, logins, IAM users, operator names), in case one appears somewhere unexpected.

**Names.** People's names have no fixed pattern. To mask them in policy documents or anywhere else, put a list of names (one per line, for example exported from HR) in a file inside the app's data volume and set `AI_REDACT_TERMS_FILE`, for example `/app/.data/redact-terms.txt`.

**Proof.** The test `tests/privacy-guard.test.mjs` plants an email, phone number, Aadhaar, PAN, card, SSN, IBAN, AWS account and key, GitHub token, JWT, database password, IP address, employee ID, database role, GitHub login, IAM user, operator name and a person's name in SQL evidence, AWS and GitHub results, laptop-scan text and policy documents. It then checks that none of them appear in any request sent to the model.

The **AI activity log** shows how many values were masked in each request.

## Review and control AI use

- **AI activity log.** Operations → AI activity log, or `GET /api/v1/ai-activity`. It lists every AI request in your organization: who made it, the operation, model, result and duration. Prompts, replies and keys are not stored.
- **Turn AI off.** Set `AI_DISABLED=1` on the app and recreate it. Every feature keeps working with its built-in rules.
- **Providers.** `AI_ENDPOINTS` accepts OpenAI-compatible chat-completions URLs and the Anthropic Messages API (`https://api.anthropic.com/v1/messages`). For example: `{"OpenAI":"https://api.openai.com/v1/chat/completions","Anthropic":"https://api.anthropic.com/v1/messages"}`.
- **Measure accuracy before relying on AI plans:**

  ```sh
  EVAL_ENDPOINT=https://api.openai.com/v1/chat/completions EVAL_MODEL=gpt-4o-mini EVAL_KEY=... \
  EVAL_CASES=/secure/labelled-sops.json node scripts/eval-planner.mjs
  ```

  The labelled file has the same format as `tests/fixtures/planner-eval/cases.json`.

## Check GitHub access for people who have left

Create a GitHub token that can read organization membership: a fine-grained token or GitHub App with **Members: read**, or a classic token with `read:org`. Prepare a reviewed JSON file that maps employee IDs to GitHub logins, for example `{"EMP104":"jordan-lee"}`. A login mapped to two employees is rejected.

```sh
GITHUB_ORG=your-org GITHUB_TOKEN=... node relay/github-access.mjs /secure/hr-scope.json /secure/github-logins.json --repos > /secure/github-leavers.json
```

For an HR CSV, add its scope file as the third argument. For each employee HR marks as terminated, the report shows one of these decisions:

- **ACCESS_RETAINED**, listing each path: organization member, outside collaborator, pending invitation or team. With `--repos`, it also lists direct access and pending invitations on each repository (up to 3,000 repositories; the token also needs repository read access).
- **NO_ACCESS**.
- **UNKNOWN**: no reviewed mapping, or GitHub could not be read completely.

The exit code is `2` when access is retained and `3` when anything is unknown, so a scheduler can alert on it. The connector only reads. It is fixture-tested and still needs qualification against your organization.

Add `--upload` as the last argument to send the report to ComplyOS with the relay's `CONTROL_URL` and `RELAY_TOKEN`. It then appears in **Operations → Leaver access in other systems**, and the incident investigator takes it into account.

## Check AWS access for people who have left

On the relay host, install the AWS CLI and sign in with a read-only identity (profile, SSO or role). Prepare a reviewed JSON file that maps employee IDs to their AWS identities. A plain string is an IAM user. Use an object to add the IAM Identity Center (SSO) user name:

```json
{"EMP104": {"iamUser": "jordan.lee", "ssoUser": "jordan.lee@corp.example"}, "EMP220": "sam.p"}
```

```sh
AWS_ACCOUNT_ID=123456789012 node relay/aws-access.mjs /secure/hr-scope.json /secure/aws-identities.json --sso --s3 --upload
```

| Checked | Needs | Counts as access |
| --- | --- | --- |
| IAM users | `iam:GetAccountAuthorizationDetails`, `iam:ListAccessKeys`, `iam:GetLoginProfile`, `iam:ListServiceSpecificCredentials`, `iam:ListSSHPublicKeys`, `iam:ListSigningCertificates` | Active access key, console password, service-specific credential (CodeCommit, Keyspaces), SSH key or signing certificate, unless the user carries the ComplyOS deny-all policy |
| IAM roles the user can assume (trust policies) | same | Listed with the user's permissions |
| `--sso` IAM Identity Center | `sso:ListInstances`, `sso:ListAccountAssignmentsForPrincipal`, `identitystore:GetUserId`, `identitystore:ListGroupMembershipsForMember`, `identitystore:DescribeGroup` | Any account assignment, direct or through a group |
| `--s3` bucket policies naming the user | `s3:ListAllMyBuckets`, `s3:GetBucketPolicy` | Listed with the user's permissions (first 1,000 buckets) |

For each employee HR marks as terminated:

- **ACCESS_RETAINED** means active IAM credentials or a single sign-on (SSO) assignment. The report lists them, with the groups, policies, assumable roles and bucket policies behind them. Only the last four characters of key IDs are stored.
- **NO_ACCESS** means no identity remains, or identities remain without credentials or assignments (noted for clean-up).
- **UNKNOWN** means there is no mapping, something could not be read, or an SSO user was mapped but `--sso` was not used.

**The AWS removal action:**
- Deactivates the IAM user's active access keys, service-specific credentials, SSH keys and signing certificates, and removes the console password.
- Adds an inline `ComplyOSLeaverDenyAll` policy (deny every action) to the IAM user. That blocks any path the other steps might miss, such as assuming a role, getting session tokens, or a credential type added later. Delete the policy to undo it.
- Deletes the user's direct Identity Center account assignments and removes them from Identity Center groups.

It never deletes users or credentials, so every step can be undone.

The independent re-check reads the same credential types and recognizes the deny-all policy. A leftover credential behind that policy no longer counts as access.

**Limits:**
- Role sessions issued before the removal stay valid until they expire (the role's maximum session duration, 1–12 hours). The report says so.
- AWS has no API to disable an Identity Center user. Removing their assignments and groups removes the access.
- Access through an external identity provider (SAML federation) ends when that account is disabled, for example with the Entra removal.

The executor additionally needs:
- `iam:UpdateAccessKey`, `iam:DeleteLoginProfile`;
- `iam:UpdateServiceSpecificCredential`, `iam:UpdateSSHPublicKey`, `iam:UpdateSigningCertificate`, and the matching List calls;
- `iam:PutUserPolicy`, which can be limited to the policy name `ComplyOSLeaverDenyAll`;
- `sso:DeleteAccountAssignment`, `identitystore:DeleteGroupMembership`;
- `sts:GetCallerIdentity`.

## Check MySQL for people who have left

The MySQL relay finds leavers whose MySQL accounts can still sign in, and what each can read (global, schema, table and column privileges, directly or through roles). It reads the grant tables' privilege columns only; password hashes are never read.

1. Create a read-only login:
   ```sql
   CREATE USER 'complyos'@'relay-host' IDENTIFIED BY '…' REQUIRE SSL;
   GRANT SELECT ON mysql.user TO 'complyos'@'relay-host';  -- and mysql.db, mysql.tables_priv, mysql.columns_priv, mysql.role_edges, mysql.global_grants
   GRANT SELECT ON payroll.* TO 'complyos'@'relay-host';   -- only for classification
   ```
2. Map leavers to accounts in a reviewed file: `{"E1001": "asha@%", "E1002": ["ravi@10.0.%", "ravi@localhost"]}`.
3. On the relay (credentials as secret references):
   ```sh
   MYSQL_URL=aws-sm:complyos/payroll-mysql#url MYSQL_SOURCE=mysql:payroll \
     node relay/mysql-access.mjs /secure/hr.csv /secure/mysql-accounts.json /secure/hr-scope.json --upload
   MYSQL_SCHEMAS=payroll node relay/classify-mysql.mjs --upload
   ```

The connection always uses TLS; the server certificate is verified except on a loopback address (`MYSQL_CA_FILE` for a private CA, `MYSQL_TLS=insecure` only for a lab server). A locked or missing account is *no access*; a login that cannot read the grant tables gives *unknown*, never clean.

**Removal** goes through the same two-person approval. The executor uses a separate login with `CREATE USER` and `CONNECTION_ADMIN` (`MYSQL_EXECUTOR_URL`); it locks the account (`ALTER USER … ACCOUNT LOCK`) and ends its open sessions. Nothing is dropped. Set `RECHECK_COMMAND="node relay/mysql-access.mjs …  --upload"` with `RECHECK_MYSQL_URL` and `RECHECK_RELAY_TOKEN` so the read-only login confirms it.

## Check SQL Server for people who have left

Same flow as MySQL. The relay finds leavers whose logins are still enabled and lists what each reaches: server roles and permissions, and in every database the user, its roles and explicit permissions. Access through a Windows group is noted but not expanded.

1. Read-only login: `CREATE LOGIN complyos_reader …; GRANT VIEW ANY DEFINITION, CONNECT ANY DATABASE TO complyos_reader;` (and `db_datareader` in the databases to classify).
2. Map leavers to logins: `{"E1001": "asha", "E1002": "CONTOSO\\ravi"}`.
3. Run `SQLSERVER_URL=aws-sm:complyos/payroll-sqlserver#url SQLSERVER_SOURCE=sqlserver:payroll node relay/sqlserver-access.mjs /secure/hr.csv /secure/sqlserver-logins.json /secure/hr-scope.json --upload`, and `SQLSERVER_DATABASES=Payroll node relay/classify-sqlserver.mjs --upload`.

Connections are always encrypted; the certificate is verified except on a loopback address (`SQLSERVER_TLS=insecure` for a lab server). Classification reports Transparent Data Encryption, Always Encrypted and masked columns, row-level security and column grants beside the content.

**Removal**: an executor login with `ALTER ANY LOGIN` and `ALTER ANY CONNECTION` (`SQLSERVER_EXECUTOR_URL`) disables the login and ends its sessions after two-person approval. Nothing is dropped. The next read-only check verifies it (`RECHECK_SQLSERVER_URL`).

## Check Okta for people who have left

`OKTA_ORG_URL=https://acme.okta.com OKTA_API_TOKEN=aws-sm:complyos/okta-reader#token node relay/okta-access.mjs /secure/hr.csv /secure/hr-scope.json --upload`

Leavers are matched by the HR employee ID in `profile.employeeNumber` (set `OKTA_EMPLOYEE_ATTRIBUTE` for another attribute). A user who can still sign in (any status except suspended, deprovisioned or staged; a locked-out user can unlock) is retained access, with their groups and assigned apps as paths. Deprovisioned users are found, not missed. Use a read-only administrator's token (or an OAuth service app with `okta.users.read` and `okta.groups.read`).

**Removal**, after two-person approval, suspends the user (reversible with unsuspend) and clears their sessions and OAuth tokens. The executor token needs `okta.users.manage`. Nothing is deleted.

## Check on-premises Active Directory for people who have left

```sh
AD_URL=ldaps://dc1.corp.example.com AD_SOURCE=ad:corp.example.com AD_BASE_DN="DC=corp,DC=example,DC=com" \
AD_BIND_DN="CN=complyos,OU=Service,DC=corp,DC=example,DC=com" AD_BIND_PASSWORD=vault:secret/complyos/ad#password \
  node relay/ad-access.mjs /secure/hr.csv /secure/hr-scope.json --upload
```

Accounts are matched by the HR employee ID in `employeeID` (`AD_EMPLOYEE_ATTRIBUTE` to change it). An enabled, unexpired account is retained access; its paths list every group it belongs to, including nested groups, with privileged groups (Domain Admins, Enterprise Admins, Administrators, operators) first. A normal domain user can read this; the connection is LDAPS (or StartTLS on `ldap://`) with the certificate verified (`AD_CA_FILE` for an internal CA).

**Removal** after two-person approval sets the *account disabled* bit in `userAccountControl`. Nothing is deleted or moved and group memberships stay, so the account can be re-enabled. Kerberos tickets already issued stay valid until they expire (10 hours by default). Delegate the executor account only *Write userAccountControl* on the user OUs.

## Snowflake

The relay talks to Snowflake's SQL API over HTTPS with key-pair authentication: the private key stays in your secret store and signs a short-lived token on the relay. No driver is installed.

```sh
SNOWFLAKE_ACCOUNT=myorg-myaccount SNOWFLAKE_USER=COMPLYOS_READER SNOWFLAKE_ROLE=COMPLYOS_READ SNOWFLAKE_WAREHOUSE=COMPLYOS_WH \
SNOWFLAKE_PRIVATE_KEY=aws-sm:complyos/snowflake-reader#private_key SNOWFLAKE_SOURCE=snowflake:myorg-myaccount \
  node relay/snowflake.mjs leavers /secure/hr.csv /secure/snowflake-users.json /secure/hr-scope.json --upload
SNOWFLAKE_DATABASES=HR,ANALYTICS node relay/snowflake.mjs classify --upload
```

- **Leavers**: a mapped user who is not disabled is retained access, with the roles granted to them. The read role needs `MANAGE GRANTS` to list every user's grants.
- **Classification**: a reproducible sample per table (hash order with a recorded seed), checked on the relay; masking policies on sensitive columns are shown as protection when the role can read `SNOWFLAKE.ACCOUNT_USAGE` (otherwise protection is marked unknown, not clean).
- **Removal** after two-person approval disables the user (running queries aborted, sign-in blocked). Nothing is dropped. The executor uses a separate service user whose role can modify users (usually `USERADMIN`).

## Check Entra ID accounts for people who have left

With a Microsoft Graph token that has `User.Read.All`, run:

```sh
ENTRA_TENANT=contoso.onmicrosoft.com ENTRA_ACCESS_TOKEN=... node relay/entra-access.mjs /secure/hr-scope.json --upload
```

Accounts are matched on the Entra `employeeId` field. An enabled account for a terminated employee is **ACCESS_RETAINED**. A disabled account is **NO_ACCESS**. No match, several matches or an incomplete read is **UNKNOWN**.

## Work through a leaver in the People page

**People** (`/leavers`) lists everyone with open access. That covers people HR marks as terminated in the GitHub, AWS IAM and Entra checks, and anyone with a PostgreSQL access incident. Select a person to see every system on one page: the account, what access remains, when it was checked and the state of its removal. If a laptop's enrollment file has `"owner": "<employee ID>"`, its content scan results appear on the person too.

**Remove access in GitHub, AWS or Entra:**

1. **Request.** An operator signed in with an individual account (`AUTH_MODE=named` or `oidc`) clicks **Request removal**. The request is bound to the account and to the report that showed the access. Only one removal per account can be active.
2. **Approve.** A *different* operator listed in `REMEDIATION_APPROVERS` approves or rejects it. Nobody can approve their own request.
3. **Execute.** The executor on your network (below) picks up the approved removal and checks the target again. It then performs exactly one action and reports back:
   - **GitHub:** removes organization membership (which also removes team access) and outside-collaborator access.
   - **AWS IAM:** first checks it is in the right AWS account, then deactivates active access keys and removes the console password. It never deletes users or keys.
   - **Entra ID:** disables the account and revokes its sign-in sessions.
4. **Verify.** The next leaver report for that system decides the result. **NO_ACCESS** marks the removal *Removed and verified*. **ACCESS_RETAINED** marks it *Re-check still found access*, and it can be requested again. The executor's own word never closes a case.

PostgreSQL rows link to the existing database removal flow in Operations.

**Approvals expire.** An approval is valid for 24 hours by default (`APPROVAL_TTL_MINUTES`, 5 minutes to 30 days). If the executor has not started by then, the removal becomes *Approval expired before execution* and must be requested and approved again. This stops an old approval from being used after the situation has changed.

**Crashes and retries.** The executor takes a removal on a five-minute lease and renews it every minute while the action runs (`PATCH /api/v1/access-removals/queue`), so a slow action is never handed to a second executor. Every attempt is recorded with its executor, start time and outcome. If the executor crashes or loses its connection before reporting back, the attempt is marked *abandoned* and the removal is retried. A retry is safe because every action is idempotent: it checks the target first, and removing access that is already gone does nothing. After five abandoned attempts the removal is marked failed. A retry of work already started may finish after the approval window. View the attempts with `GET /api/v1/access-removals/attempts?id=<removal id>`. Every attempt and outcome is also recorded in the evidence vault.

**Set up the executor** on a host with write credentials for one system, separate from the read-only relay:

```sh
node scripts/identity.mjs issue relay github-executor github:your-org   # prints EXECUTOR_TOKEN
# add the name to REMEDIATION_EXECUTORS, e.g. {"installation":["github-executor"]}

CONTROL_URL=https://complyos.example.com EXECUTOR_TOKEN=... GITHUB_TOKEN=<token with admin:org> \
RECHECK_COMMAND="node relay/github-access.mjs /secure/hr.json /secure/github-logins.json --upload" \
RECHECK_RELAY_TOKEN=<read-only relay token> RECHECK_GITHUB_TOKEN=<read:org token> GITHUB_ORG=your-org \
node relay/remove-access.mjs
```

The executor's source must match the report source exactly (`github:<org>`, `aws:<account ID>`, `entra:<tenant>`). After each removal it runs `RECHECK_COMMAND` with the separate read-only credentials, so an independent identity confirms the result straight away. Executors cannot upload leaver reports, and read-only relays cannot take removal work.

| System | Executor credentials |
| --- | --- |
| GitHub | Token with `admin:org` (or a GitHub App with Members: write) |
| AWS IAM | AWS CLI profile allowing `iam:ListAccessKeys`, `iam:UpdateAccessKey`, `iam:DeleteLoginProfile`, `sts:GetCallerIdentity` |
| Entra ID | Graph token with `User.EnableDisableAccount.All` and `User.RevokeSessions.All` in `ENTRA_ACCESS_TOKEN` |

## Laptops from ManageEngine Endpoint Central

IT can bring every managed laptop into the audit without installing the ComplyOS collector on each one. The relay reads Endpoint Central (read-only): laptop name, operating system, disk encryption (BitLocker or FileVault) and the agent's last contact. Each laptop then counts in the laptop encryption check and in the laptop coverage, exactly like a laptop that runs the collector.

1. In **My teams** (IT's manager) or **Settings**, connect *ManageEngine Endpoint Central* with the server host name. This creates a relay credential bound to that server.
2. On the relay, set the settings shown. Keep the key in your own secret store:
   - On-premises: `ME_API_KEY=vault:secret/complyos/manageengine#key` (an API key of a technician with the read-only role).
   - Cloud: `ME_ZOHO_REFRESH_TOKEN`, `ME_ZOHO_CLIENT_ID`, `ME_ZOHO_CLIENT_SECRET` and `ME_ZOHO_ACCOUNTS_URL` (for example `https://accounts.zoho.in` for India), with scopes `DesktopCentralCloud.Inventory.READ` and `DesktopCentralCloud.Common.READ`.
3. Run `node relay/manageengine.mjs --upload` on a schedule.

A laptop's evidence is dated by its own last contact, not by the upload, so a laptop that stopped checking in goes stale. When encryption cannot be read, the laptop is counted as *unknown*, never as encrypted. Endpoint Central's API paths differ between versions; set `ME_COMPUTERS_PATH` and `ME_ENCRYPTION_PATH` if yours differ from the 1.4 defaults.

## Laptops from Jamf Pro and CrowdStrike Falcon

- **Jamf Pro** (Macs): `JAMF_URL=https://acme.jamfcloud.com JAMF_CLIENT_ID=… JAMF_CLIENT_SECRET=vault:… node relay/endpoints.mjs jamf --upload`. An API client with *Read Computers*; reads FileVault state and last check-in (owner details are not requested). Macs then count in the encryption check and coverage like ManageEngine laptops.
- **CrowdStrike Falcon**: `FALCON_CLOUD=eu1 FALCON_CLIENT_ID=… FALCON_CLIENT_SECRET=aws-sm:… node relay/endpoints.mjs crowdstrike --upload`. An API client with *Hosts: Read*. Falcon tells which workstations have the sensor and when it last reported (stale after 7 days); it does not report disk encryption, so its records are a separate signal: they add laptops to the coverage count and never replace encryption evidence from another source.

## HR from Zoho People

Every leaver check (PostgreSQL, Entra ID, AWS, GitHub) can read employees straight from Zoho People instead of an exported CSV. Put `zoho-people` where the HR file goes:

```sh
node relay/entra-access.mjs zoho-people /secure/hr-scope.json --upload
node relay/aws-access.mjs zoho-people /secure/hr-scope.json /secure/aws-identities.json --upload
```

The scope file gives the `source` (and `resources` for databases). Settings on the relay, all values as references to your own secret store:

| Setting | Example |
| --- | --- |
| `ZOHO_PEOPLE_URL` | `https://people.zoho.in` (or `.com`, `.eu`) |
| `ZOHO_ACCOUNTS_URL` | `https://accounts.zoho.in` |
| `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_REFRESH_TOKEN` | OAuth client with scope `ZOHOPEOPLE.forms.READ`; secret and token as `aws-sm:…`, `vault:…`, `azure-kv:…` or `local:…` |
| `ZOHO_PEOPLE_LEAVER_STATUSES`, `ZOHO_PEOPLE_ACTIVE_STATUSES` | Optional, comma-separated; defaults cover Active, Terminated, Resigned, Exit, Left and similar |

Only the employee ID, employment status and designation are kept; names, emails and every other field are dropped on the relay as each page arrives. If Zoho returns a status that is in neither list, the run stops and names it, so a leaver is never silently dropped. `node relay/zoho-people.mjs <source> > hr.json` writes the same feed to a file.

## HR from Workday or Darwinbox

Like Zoho People, put the system's name where the HR file goes: `node relay/entra-access.mjs workday /secure/hr-scope.json --upload` (or `darwinbox`). `node relay/hr-feed.mjs workday|darwinbox|zoho-people <source> > hr.json` writes the feed to a file. Only employee ID, status and role are kept; every other field is dropped on the relay. A status in neither list stops the run and is named.

**Workday**: publish a custom report as a web service (RaaS) listing every worker with Employee ID, worker status and job profile, and give an Integration System User access to it.

| Setting | Example |
| --- | --- |
| `WORKDAY_REPORT_URL` | `https://wd2-impl-services1.workday.com/ccx/service/customreport2/acme/ISU_ComplyOS/HR_Feed` |
| `WORKDAY_USER`, `WORKDAY_PASSWORD` | the Integration System User; password as `vault:…` / `aws-sm:…` (or `WORKDAY_TOKEN` for OAuth) |
| `WORKDAY_ID_FIELD`, `WORKDAY_STATUS_FIELD`, `WORKDAY_ROLE_FIELD` | report column names (defaults `Employee_ID`, `Worker_Status`, `Job_Profile`) |
| `WORKDAY_LEAVER_STATUSES`, `WORKDAY_ACTIVE_STATUSES` | optional status lists |

**Darwinbox**: the employee master API with the API key and dataset key Darwinbox issues.

| Setting | Example |
| --- | --- |
| `DARWINBOX_URL` | the employee API address from your Darwinbox tenant |
| `DARWINBOX_API_KEY`, `DARWINBOX_DATASET_KEY`, `DARWINBOX_USER`, `DARWINBOX_PASSWORD` | as secret references |
| `DARWINBOX_LIST_FIELD`, `DARWINBOX_ID_FIELD`, `DARWINBOX_STATUS_FIELD`, `DARWINBOX_ROLE_FIELD` | response field names (defaults `employee_data`, `employee_id`, `employee_status`, `designation`); confirm against your tenant's API documentation |

## Apps with access to Microsoft 365 (shadow SaaS)

Every app someone consented to in the Microsoft tenant can keep reading mail or files long after anyone remembers it. The Entra relay lists them all, with what each can reach and who consented:

```sh
ENTRA_TENANT=contoso.onmicrosoft.com ENTRA_TENANT_ID=<tenant GUID> ENTRA_ACCESS_TOKEN=azure-kv:<vault>/complyos-entra-reader \
  node relay/entra-apps.mjs --upload
```

It needs the Graph application permission `Application.Read.All` (and `Directory.Read.All` to read consent grants on some tenants). Microsoft's own apps are left out. An app is **high risk** when it can use mail, files, sites, chat or the directory, holds application permissions (which act without any signed-in user), or comes from an unverified third party with data access. Consent by individual users is shown as a count, never who. Results appear under Operations → Apps with access, in the team view of the team that owns the Entra tenant, and in the signed audit report. If consent grants cannot be read, the inventory is marked incomplete instead of showing no consents.

## Publish the relay image

Every push to `main` that changes the relay builds `ghcr.io/<owner>/complyos-relay` (`latest` and `sha-<commit>`, amd64 and arm64) after running it once against a real PostgreSQL (`.github/workflows/relay-image.yml`). The run checks that the relay classifies a table and uploads no data values.

1. After the first run, open the package on GitHub (**Packages → complyos-relay → Package settings**) and set its visibility to **Public**, so customers can pull it without a GitHub login. The image holds no secrets: settings come from each customer's `relay.env`.
2. On the ComplyOS server set `COMPLYOS_RELAY_IMAGE=ghcr.io/<owner>/complyos-relay:latest`, or pin a `sha-…` tag or digest. For hosted customers, export it before `tenant.sh create`.
3. Downloaded relay packages then contain only `compose.yaml`, `relay.env` and a README. Customers update with `docker compose pull && docker compose up -d`.

With `COMPLYOS_RELAY_IMAGE` empty, packages carry the code and build the image on the customer's host, as before.

## Data leaving the company: sign-ins, downloads and bulk reads

**Operations → Data leaving** shows confidential data that may be leaving the company's control. Turn each check on per connection in **Settings → Connections** by setting **Activity checks** to On. ComplyOS reads activity logs only and keeps counts per person, device, file and table: never file contents, message contents or row values.

| Check | Connection | Extra read-only permission | Finding |
| --- | --- | --- | --- |
| Sign-ins from devices the company does not manage | Microsoft Entra ID | Graph `AuditLog.Read.All`, `Policy.Read.All` (sign-in logs need Entra ID P1 or P2) | Each person and personal or unknown device used to open Microsoft 365 or other company apps in the last 24 hours. High if HR lists the person as having left. |
| No device policy | Microsoft Entra ID | as above | No enabled Conditional Access policy for all users and Office 365 requires a compliant or joined device. |
| Confidential downloads | Microsoft 365 | Office 365 Management APIs `ActivityFeed.Read`, Graph `User.Read.All` | Files downloaded or synced from a library the data map marks as personal, financial or restricted. High when the device is not managed. |
| Mass downloads | Microsoft 365 | as above | One person downloading `ACTIVITY_MASS_DOWNLOADS` files or more in a day (default 100). |
| Downloads by leavers | Microsoft 365 | as above | Any download by an account HR lists as having left. |
| Bulk reads | PostgreSQL (direct or relay) | `pg_stat_statements` extension and `GRANT pg_read_all_stats` | A login reading `ACTIVITY_BULK_ROWS` rows or more (default 10,000) from a sensitive table between two checks. Logins listed under **Service logins** (your applications) are not flagged, and nor is ComplyOS's own login. |

How the pieces fit together:

- **Which files and tables are confidential** comes from the data map (Microsoft 365 and database classification). Turn classification on first, otherwise downloads and reads cannot be matched.
- **Who has left** comes from the HR connection, matched by the employee ID in Entra ID.
- **The first bulk-read check** only records the totals. Counting starts from the second check, so reads before ComplyOS started watching are not reported. A reset of the database statistics is handled.
- **Relays**: set `ACTIVITY=on` in `relay.env` (or tick the option before downloading the relay). The relay keeps its totals in the `state` volume.
- **What it does not cover yet**: copies to USB drives on laptops (use your endpoint DLP or EDR), Okta sign-ins, and MySQL or SQL Server reads.

## Find and fix public Microsoft 365 files

The sharing review finds SharePoint (and optionally OneDrive) files shared through an **Anyone with the link** link. For those files only, it reads the content on the relay and checks for personal data. Only categories and counts are sent to ComplyOS: file contents and matched values stay on the relay.

1. In Entra ID, register an app for the relay with the **application** permissions `Sites.Read.All` and `Files.Read.All` (add `User.Read.All` to include OneDrive), and grant admin consent.
2. Issue a relay credential bound to the tenant: `node scripts/identity.mjs issue relay m365-reader m365:contoso.onmicrosoft.com`.
3. Run the review on the relay:

   ```sh
   M365_TENANT=contoso.onmicrosoft.com M365_ACCESS_TOKEN=... CONTROL_URL=... RELAY_TOKEN=... \
   node relay/m365-sharing.mjs --upload            # add --onedrive to include OneDrive, --no-content to skip reading files
   ```

Results appear in **Operations → Files shared with anyone**. Each file is listed with its site, library and link (view or edit, with expiry), plus one of:

- **Personal data:** emails, phone numbers, Aadhaar, PAN, card numbers, keys and so on were found, with counts.
- **No personal data found.**
- **Not inspected:** an unsupported type (images, PDFs), too large, or unreadable. Never treated as clean.

The review reads text, CSV, JSON, Markdown, HTML, Word, Excel, PowerPoint and OpenDocument files up to 20 MB. Downloads are only accepted from SharePoint hosts. The Graph token is never sent to the download host.

**Fix a public link.** Click **Request link removal**. A second approver approves. An executor with a Graph token that has `Files.ReadWrite.All` (`M365_ACCESS_TOKEN`, source `m365:<tenant>`) reads the file's current permissions and deletes only its **Anyone** links. People and groups with direct access keep it. The fix is marked *Fixed and verified* only when the next **complete** review no longer finds a public link on the file. A partial review cannot verify a fix. Set `RECHECK_COMMAND="node relay/m365-sharing.mjs --upload"` and `RECHECK_M365_ACCESS_TOKEN` on the executor to re-scan automatically after each fix.

## Issue a signed audit report for auditors

In **Reports**, click **Generate signed PDF**. The report covers:

- a summary;
- open access for each person, across PostgreSQL, GitHub, AWS and Entra ID;
- the removal log: who requested each removal, who approved it, when it was executed, the result and the evidence that verified it;
- Microsoft 365 files shared with anyone;
- laptop scan counts;
- coverage gaps, so unknown results are shown rather than hidden;
- AI use, including how many values were masked;
- an evidence index giving the SHA-256 ID of every stored collection.

Each PDF is signed with Ed25519 and recorded in an append-only report register. The register lists who issued each report and when.

**Verifying a report.**

- In the app: choose **Verify a report PDF**. The result says whether the file is an unchanged report issued by this installation.
- Offline, for example by an external auditor: download the report's signature (**Report register → Signature**, or `GET /api/v1/reports/audit?id=<id>&format=signature`) and the public key (**Download public key**, `GET /api/v1/reports/signing-key?format=pem`). Then run:

  ```sh
  node scripts/verify-report.mjs report.pdf signature.json complyos-report-key.pem
  ```

  Changing even one byte of the PDF makes verification fail.

**Signing key.** By default, a key is created once in the app's data volume (`/app/.data/report-signing-key.pem`) and included in backups. For production, create an Ed25519 key (`openssl genpkey -algorithm ed25519 -out report-key.pem`), keep it in your secrets manager, mount it into the app and set `REPORT_SIGNING_KEY_FILE`. Give auditors the public key or its key ID out of band.

**Rotating the signing key.** Replace the key file and restart the app. Every key the app has used is kept, as a public key only, in `signing-keys/` in the data volume (or `REPORT_SIGNING_KEYRING_DIR`). Reports and vault checkpoints signed before the rotation therefore still verify. `GET /api/v1/reports/signing-key` lists the old keys under `previousKeys`. Give auditors each key; `scripts/verify-vault.mjs` accepts several key files.

API: `POST /api/v1/reports/audit` returns the PDF, with `X-Report-Id`, `X-Report-Sha256` and `X-Report-Signature` headers. `GET /api/v1/reports/audit` returns the register. `POST /api/v1/reports/verify` checks an uploaded PDF.

## Access history: who had access on a date

ComplyOS keeps every access report it receives, so it can answer questions about the past. **Operations → Access on a date** shows who could access what at the end of a chosen day, for example "who could read `public.salaries` on 1 October?". It covers PostgreSQL tables and Entra ID, AWS and GitHub leaver checks.

- Each source uses its latest report collected on or before that date. The result shows how old that evidence was.
- Sources with no report yet are listed as **not covered**, so an empty answer never hides missing evidence.
- On each person's page (**People**), **History** shows their access as periods per system, account and target, such as "access from 29 Sep until 3 Oct, then no access". It also shows when each removal was requested, approved, executed and verified.

API:
- `GET /api/v1/access-history?at=2026-10-01T23:59:59Z&target=salaries` for access on a date; `employee` and `system` narrow it further.
- `GET /api/v1/access-history?employee=E104&timeline=1` for one person's history.

The history is read from the stored reports, which are themselves sealed in the evidence vault, so it cannot be edited separately.

## Evidence vault: prove nothing was changed

The database itself adds every record that matters to a per-organization **hash chain** the moment it is stored. That covers collected evidence, database access reviews, leaver checks, sharing reviews, laptop scans, audit plans, AI activity, incident notes, settings changes, issued reports, and every state of every removal: requested, approved, executed, verified.

Each entry records the SHA-256 of the record's content and the hash of the previous entry. That makes these changes detectable:

| Change | Detected as |
| --- | --- |
| A stored record is edited | record was changed |
| A stored record is deleted | record was deleted |
| A ledger entry is edited, removed or reordered | entry was altered / does not link / missing or reordered |
| The whole chain is rewritten after a checkpoint | checkpoint does not match the chain |

A rewrite of the whole chain is only detectable after a signed checkpoint. So the vault is **sealed** with an Ed25519-signed checkpoint, using the same key as audit reports, every time an audit report is generated or someone clicks **Seal now**. Seal regularly, for example nightly with `curl -X POST -u ... https://<host>/api/v1/evidence-vault`.

The app can read the chain but cannot change or delete entries. The database tests check this, and also check that changes made directly as a database superuser are caught.

**In the app:** **Reports → Evidence vault** shows whether the vault is intact, the number of entries, the last seal and any problems.

**For auditors:** **Export for auditors** (`GET /api/v1/evidence-vault?export=1`) downloads the chain, the current records and the signed checkpoints. The auditor verifies it offline, with only Node.js and the public key you gave them separately:

```sh
node scripts/verify-vault.mjs complyos-vault-<org>-<date>.json complyos-report-key.pem
```

Each audit report PDF also states the vault's size and head hash at the time it was issued.

**Checkpoints outside the database.** The vault and its checkpoints live in the same database, so someone with full database access could rewrite both. To detect that too, set `VAULT_ANCHOR_DIR` on the app to a folder on storage the database administrators cannot change. S3 with Object Lock (mounted, or synced every few minutes) is one example; any write-once storage works. Every seal also writes a signed copy of the checkpoint there, and verification compares the database against those copies. A missing or rewritten checkpoint is reported as *checkpoint kept outside the database is missing from it*. Verification reads the chain, its checkpoints and every record from one consistent database snapshot.

Records that existed before the upgrade are added once, in a fixed order, the first time migration 032 runs.

## Evidence retention and legal hold

In **Settings → Evidence retention and legal hold**, an administrator sets how long each kind of evidence is kept, from 30 to 3,650 days:
- laptop and device evidence;
- database access reviews;
- leaver checks;
- Microsoft 365 sharing reviews;
- the AI activity log.

Leave a period empty to keep that evidence forever, which is the default. Removing a period never deletes anything.

Once a day, the collection monitor deletes records older than their period, except:

- **Records under an active legal hold.** A hold covers all evidence, one employee (`employee:EMP104`, any record mentioning that ID), or one source (`source:github:acme`). Holds stay until someone releases them.
- **Records still in use**, for example a database review that an open incident or removal refers to.

**Preview what would be deleted** shows the counts without deleting anything. Each deletion is first written to the evidence vault as a *purge* entry, with the category, period and who ran it. The vault therefore still verifies after authorized deletions, while a record deleted any other way is still reported as tampering. Placing, releasing and changing holds and periods is recorded in the vault too.

Decisions, removals, approvals, issued reports, settings history and the vault itself are not deleted by retention.

## Framework coverage: SOC 2, ISO 27001, PCI DSS, DPDP and your own

**Reports → Framework coverage** shows, for each framework, which controls the current evidence supports. Each signed audit report includes the same tables.

| Framework | Controls mapped |
| --- | --- |
| SOC 2 Trust Services Criteria (2017, points of focus 2022) | CC6.1, CC6.2, CC6.3, CC6.7, CC7.2, CC8.1 |
| ISO/IEC 27001:2022 Annex A | A.5.14, A.5.15, A.5.18, A.5.28, A.5.33, A.6.5, A.8.1, A.8.12, A.8.15, A.8.24 |
| PCI DSS 4.0 | 7.2.1, 7.2.4, 8.2.5, 10.2.1, 10.3.2, 10.5.1 |
| DPDP Act 2023 (India) | s.8(4), s.8(5), s.8(7) |

Each control relies on one or more **evidence signals**:
- the four audit checks: database access, leaver access, public sharing and laptop encryption;
- the platform safeguards: two-person approval, independent verification, the evidence vault, retention and activity logging.

A control's status is its weakest signal:

- **supported:** the evidence in scope shows no open findings, and the safeguard is in place.
- **gap:** there are open findings, or the vault failed verification.
- **not assessed:** the check is not in the approved audit plan, its evidence is missing or stale, or the safeguard is not yet in use (for example, no removal has been verified yet).

ComplyOS never claims a control without evidence. The built-in mappings are suggestions: confirm them with your auditor. A "supported" status means the evidence ComplyOS collects supports the control. It does not mean the whole control is met, because most controls also need policies and procedures that ComplyOS does not check.

**Your own frameworks.** For RBI directions, internal standards or any other framework, an administrator uploads a JSON file under **Add your own framework**. The file lists each control's ID, title and the signals it relies on. Start from `docs/frameworks/rbi-template.json`. It has the right structure and suggested signals, but your compliance team must fill in the exact paragraph references from the direction that applies to you. Uploaded frameworks belong to your organization and are recorded in the evidence vault.

## Find where sensitive data lives (data classification)

ComplyOS can find which database tables and SharePoint or OneDrive libraries hold personal, financial or secret data, so the data owner does not have to label everything by hand. Values are read and checked **on the relay**. ComplyOS receives only the category, how it was found (column name, values, or both) and the share of sampled values that matched.

**Databases (PostgreSQL):**

```sh
SOURCE_DATABASE_URL=postgres://complyos_reader:…@db/payroll CONTROL_URL=… RELAY_TOKEN=… \
node relay/classify-postgres.mjs payroll-primary --schemas public,hr --sample 100 --upload
```

The command checks column names in every table of the listed schemas. With `--sample N` (default 100, or `0` to check names only), it also reads a **random** sample of up to N rows per table, in a read-only transaction:
- tables under 20,000 rows are shuffled whole;
- larger tables use row sampling (`TABLESAMPLE BERNOULLI`);
- tables over 5 million rows use page sampling (`TABLESAMPLE SYSTEM`).

Each table records the sample size and method. Each category records the number of matches and of values checked.

**Confidence.** Each match is graded:
- **high (confirmed):** the value passes its checksum or strict structure check, and the column name or nearby words say what it is;
- **medium:** one of the two;
- **low:** the pattern alone.

Phone numbers have no checksum, so they never reach *confirmed*. Headline numbers use confirmed matches only. Everything else is listed as *needs review*.

**Volume.** Each table shows *rows with at least one identifier*: the sample's match rate times the row count, with a 95% interval. It is exact when the whole table was read. The unit is rows, not people, because one person can appear in many rows.

**Measured accuracy.** `npm run eval:detectors` runs both detectors, the relay's and the laptop's, on a generated corpus of about 10,000 records. The corpus holds valid identifiers with and without context, plus look-alikes: SKUs, barcodes, invoice and order numbers, 12-digit IDs, Aadhaar-shaped numbers that fail Verhoeff, and card-length numbers that fail Luhn. The command prints precision and recall per identifier. CI fails if any figure drops below `tests/fixtures/detector-baseline.json`.

Current figures (ruleset 2026.12.3):
- **Confirmed matches:** 100% precision for every identifier.
- **Candidates (any tier):** precision is 97% for Aadhaar, 96% for cards and 87% for phone numbers, because some random IDs pass the checksums by chance. Those stay candidates and never become confirmed.

**Reproducing a result.** The row count is exact up to 1 million rows. Each report records the sampling seed and the detection ruleset version. `--seed N` repeats an earlier sample exactly.

A column is classified as holding a category in two cases:
- **It is common:** at least 3 sampled values, and at least 20% of the non-empty ones, match.
- **It is rare but validated:** a single value that passes a checksum or strict format check (Aadhaar, PAN, GSTIN, card number, US SSN, secrets). This is shown as *rare content*.

**Birth dates and addresses** are counted only where the text names them:
- a date is a birth date only after "DOB", "date of birth" or "born on";
- an address (an address word followed by a PIN code) is counted only when a strong identifier, such as a PAN, Aadhaar or card number, appears in the same text.

Other dates and addresses are not reported.

**SharePoint and OneDrive:**

```sh
M365_TENANT=contoso.onmicrosoft.com M365_ACCESS_TOKEN=… node relay/m365-classify.mjs --files 50 --upload
```

This samples up to 50 text and Office files per library, using the same Graph permissions as the sharing review.

**Classes:**

| Class | Contains, for example |
| --- | --- |
| restricted | Aadhaar, PAN, US SSN, card numbers, passport or licence numbers, health data, secrets and keys |
| personal | email, phone, date of birth, person names, addresses |
| financial | bank accounts, IBAN (mod-97 checked), IFSC (in names and values), GSTIN (checksum-validated), salary |

Results appear in **Operations → Data map** and in the audit report. Each database table also shows whether an access review policy covers it. **Sensitive tables without an access review** are flagged, so you can add them to `policy.json` and ComplyOS starts checking who can read them. The classification feeds ISO 27001 A.5.9 and A.5.12 in Framework coverage.

Name and pattern matching finds most structured personal data, but it is not perfect. A sample can miss a value that appears only once in a very large table, and weakly checked categories (email, phone) still need the 3-match threshold. Treat the data map as a starting point for the data owner's review. The laptop scanner and the relay use the same detectors. Shared test cases in `tests/fixtures/detector-vectors.json` keep the two in agreement.

### Duplicates, test copies and keyed fingerprints

Headline numbers count each place once and only production data:

- **Environments.** Locations whose path or name says test, fixture, sample, staging, dev, QA, demo; backup, dump, snapshot, `_bak`; or archive, old, legacy are reported as *test*, *backup* or *archive* beside the headline, not in it. A database source named that way (for example `payroll-staging`) puts all its tables there. Backup copies still need an access review and still show in the data map.
- **Duplicate files.** On laptops, a file with the same content as one already counted is marked as a duplicate and counted once.
- **Keyed fingerprints.** File identity and distinct-value counts use HMAC-SHA256 with a secret that stays in your network, never a plain hash (a plain hash of an Aadhaar or card number can be reversed by trying every number). Laptops use their own enrolment key unless IT adds a shared `"value_key": "<64 hex characters>"` (from `openssl rand -hex 32`) to every laptop's `device.json`; then the same file is recognised as a duplicate across laptops. ComplyOS never receives the value key or any per-value fingerprint, only counts (for example "2 distinct Aadhaar numbers").

### Protection beside content

Content says *what* data is in a place; protection says *how exposed* it is. Both are shown side by side:

- **Databases** (data map, report): whether the relay's connection to the database is encrypted (TLS) and the server's `ssl` setting; per sensitive table, row-level security, masking rules (PostgreSQL Anonymizer `MASKED WITH` labels), column-level grants and binary (likely application-encrypted) columns. Sensitive columns with none of these are listed as **in clear**. Read from the catalog only.
- **Laptop files**: password-protected Office and PDF files are counted on each scan and marked on each finding. Encrypted Office files cannot be read without the password, so they are counted as not inspected rather than guessed.
- **S3** (`relay/aws-access.mjs --s3`): default encryption (SSE-S3, SSE-KMS or none) and whether all four public-access-block settings are on, per bucket. Needs `s3:GetEncryptionConfiguration` and `s3:GetBucketPublicAccessBlock`.
- **Microsoft 365 sharing**: the access list is the sharing review itself (links shared with anyone, their type and expiry).

### Suggestions from names (AI on metadata only)

In the data map, each database has **Suggestions from names**. It suggests categories for columns the rules did not classify, from table and column names and types only (for example `cust_uid_no` as a possible Aadhaar column), and sorts hits that need review into *template*, *test data*, *real record* or *unclear* from their context: location, environment, match ratio and the categories of neighbouring columns. No data value is read or sent; names still pass the privacy guard. Built-in rules answer without a model. Suggestions change nothing until a person acts on them, and each run is logged as AI activity.

## Rate limits across replicas

Write requests are rate limited per client address and route group (for example 120 per minute on `/api/v1/` writes, 20 per minute on AI requests). With a database, the windows are shared by every app replica in PostgreSQL, so running several replicas does not multiply the limit; the stored key is a hash of the route group and address, so client addresses are never stored. If the database cannot be reached, each replica falls back to its own window and logs a warning once a minute. `RATE_LIMIT_STORE=memory` keeps per-replica limits only; `RATE_LIMIT_DISABLED=1` turns limits off while investigating a false positive.

## Tracing with OpenTelemetry

Set `OTEL_EXPORTER_OTLP_ENDPOINT` (an OTLP/HTTP collector, for example `http://otel-collector:4318`) to trace the app, the collection monitor and relays. Relays and executors start tracing with `node --import ./lib/otel-register.mjs relay/…` (or `NODE_OPTIONS=--import=/opt/complyos/lib/otel-register.mjs`) and the same variable on the relay host; `OTEL_SERVICE_NAME` names each process. W3C trace context links a relay's upload to the app request that stored it, and database calls appear as child spans.

Spans carry no personal data: before export, query strings and fragments are cut from URLs, SQL text and parameters, header values, user agents, user names and client or peer addresses are removed. Only methods, route paths, status codes, timings and system names remain. With the variable empty, nothing is loaded.

## Health checks and upgrades

`GET /api/health` needs no sign-in. It returns `{"status":"ok","database":"ok"}` with status 200 when the app can reach PostgreSQL, and 503 otherwise. Point your load balancer or uptime monitor at it. The Docker image uses it as its container health check.

The app container runs as the unprivileged `node` user. After upgrading an installation whose `evidence` volume was created by an older root-run image, change its owner once:

```sh
docker compose run --rm --user root --entrypoint chown app -R node:node /app/.data
docker compose up -d
```

## Verification

Run `npm test` for signed-bundle checks and a PostgreSQL-backed role membership, revocation and migration test. Run `npm run build` for the application build.

## Connect your own model

Select **AI Copilot** in the overview to open **AI model connection**. Select a provider, choose a server-approved model ID available to your account, provide the API key when the provider requires one, and select **Test connection**. Select an assessment and **Generate summary** to explain its counts and freshness. Each browser session supplies its own credentials. Reloading or clearing the connection releases the key from application state. Use HTTPS when operating remotely and keep request bodies and authorization headers out of proxy logs.

OpenAI is available by default. To offer a private gateway, Ollama, vLLM or another OpenAI-compatible service, set the following on the **app server** and restart it (recreate the app container for Compose):

```sh
export AI_MODELS='{"OpenAI":["gpt-4o-mini"],"Internal model":["internal-small"]}'
export AI_ENDPOINTS='{"OpenAI":"https://api.openai.com/v1/chat/completions","Internal model":"https://models.example.org/v1/chat/completions"}'
```

Replace the example URL with the full chat-completions endpoint. The provider must accept a model and messages and return text in `choices[0].message.content`. The server uses bearer authentication when a key is supplied. Private keyless models can leave the key blank. Loopback HTTP is supported for local inference; inside a container loopback refers to that container. Endpoints using other protocols or authentication schemes need a compatible gateway. Test calls may incur provider charges.

The default model selection is OpenAI's `gpt-4o-mini`. For an existing deployment with other models or custom endpoints, add their exact IDs to `AI_MODELS` before upgrading. Replace the example model names with IDs offered by your provider. An empty model map (`{}`) disables inference. When using Compose, set these values in the deployment environment or its private `.env` file and recreate the app container.

To restrict destinations by organization, set `AI_TENANT_PROVIDERS` to a JSON object such as `{"installation":["Internal model"],"finance":[]}`. When this setting is present, an omitted organization or an empty provider list disables model calls for that organization. Without it, analysts can use the installation's approved connections.

Both operations use the same outbound privacy policy (`complyos.model-privacy/v1`). The connection probe sends a fixed message. A summary sends a freshness flag and three count ranges (0–4, 5–9, 10–49 or 50+). Exact counts, timestamps, employee identifiers, access reports and source names stay in ComplyOS. Unexpected summary fields or invalid types block transmission. The application logs the policy version and allow/block decision. This applies to hosted and private endpoints. Review proxy and provider logging independently.

## Individual operator and relay credentials

For a dedicated organization, set `AUTH_MODE=named` on the app and run the migrations. Recreate the Compose app after changing modes. Named mode authenticates each request against PostgreSQL and disables the shared credentials. Existing deployments default to `shared` for compatibility.

Run these commands on the control-plane host with administrative database access (or prefix each with `docker compose run --rm migrate`):

```sh
node scripts/identity.mjs issue operator alice
node scripts/identity.mjs issue relay payments-relay payments-primary
```

Each issue command prints a generated secret once. Deliver it through your secret manager. An operator signs in with the issued name and secret. To remove that operator’s access, run `node scripts/identity.mjs revoke operator alice`. A relay uses its secret as `RELAY_TOKEN` and submits only the source named at issuance. To revoke it, run `node scripts/identity.mjs revoke relay payments-relay`. Revocation applies to subsequent requests. For rotation, issue a distinct name, deploy its credential, verify access, then revoke the previous name. Prior assessments retain their original submitter attribution; assessments predating this feature show “Unrecorded”.

### Organization membership

After running database migrations, existing credentials and shared mode use the `installation` organization. In named mode, provision an organization and bind each new credential using the administration CLI:

```sh
node scripts/identity.mjs create-organization payments
COMPLYOS_ORGANIZATION_ID=payments node scripts/identity.mjs issue operator payments-review reviewer
COMPLYOS_ORGANIZATION_ID=payments node scripts/identity.mjs issue relay payments-relay finance-db
```

Use the same organization for role changes and revocation. Identity names are unique per credential kind across the deployment. Assessment uploads, reads, comparison history, collection health and AI assessment counts use the credential's stored organization. Collection alert history and webhook status also follow the authenticated organization. Each monitor runs for one configured organization. Device uploads inherit the organization in the server-side enrollment registry. Enroll with `node scripts/evidence.mjs enroll DEVICE ORGANIZATION` using an existing organization. Legacy hex-key entries and enrollments without an organization use `installation`. Retrieve an upload by its receipt with authenticated `GET /api/v1/evidence?id=SHA256`. Shared-hosting qualification still requires tenant-aware audit, evidence, delivery and database isolation.

### Database isolation for evidence

Device uploads, receipt lookups and local evidence imports run in transactions under the `complyos_evidence` role. PostgreSQL checks the transaction’s organization on reads and inserts. A missing organization context gives that role no visible rows. Each transaction releases its role and organization settings on commit or rollback.

Migration 011 creates a restricted non-login role and requires permission to manage roles and alter the evidence table. For a separately provisioned application login, grant it membership in `complyos_evidence` with permission to `SET ROLE`. Compose gives the migration job administrative access. Its two long-running services use separate non-administrative logins.

Migration 012 adds the `complyos_assessment` and `complyos_monitor` roles. Assessment uploads, history, summaries and graph reads use the first role. Alert sweeps use the second. Since migration 014, dashboard health checks use the read-only alert role. Grant separately provisioned runtime logins permission to switch into the roles their processes use. Graph views apply the caller’s row policies.

Migration 013 applies organization policies to alert episodes, failed checks, monitor heartbeats and webhook deliveries. The app reads alert history and delivery status under `complyos_alert_reader`. A webhook worker uses `complyos_delivery` to claim a queued event and record its outcome. If you provision separate logins, grant the app and worker permission to switch into their respective roles. The claim commits before the HTTP request so a slow receiver does not hold a database transaction open.

Migration 015 replaces the app’s direct identity-table grants with permission to call `public.authenticate_identity(text,text,text)`. A matching active credential returns the principal’s name, source, AI permission and organization. Collection health readers see active relay inventory for their current organization. Existing credentials continue to work. Deploy this migration together with the updated app because the previous app queried the table directly. For DBA-managed logins, replace the old identity-column grants with the function grant in [runtime provisioning](../scripts/provision-runtime.sql).

Run `node --test --test-concurrency=1 tests/integration/*.test.mjs` with `COMPLYOS_TEST_DATABASE_URL` pointing to a fresh disposable PostgreSQL database. The tests apply migrations, create organizations and open simultaneous connections.


### Operator permissions

In named mode, a **reviewer** can read assessments and an **analyst** can also list model providers, test connections and request AI summaries. To issue a review-only credential, run `node scripts/identity.mjs issue operator alice reviewer`. Change an existing credential with `node scripts/identity.mjs set-role operator alice analyst` or substitute `reviewer`. Changes take effect on the next API request. Existing operator credentials, issuance without a role, and shared operator mode retain analyst access for compatibility.

[Run a read-only pilot and reconcile the results](read-only-pilot.md)

[Configure the collection alert monitor](read-only-pilot.md#automated-collection-alerts)

[Enable signed webhook notifications for collection alerts](read-only-pilot.md#deliver-transitions-to-an-approved-webhook)

### Source observations in assessment evidence

New relay results carry `evidence.observations` through encrypted delivery, database storage and assessment history. Each record uses `complyos.observation/v1` and identifies the question checked (`kind`), the source reference, employee (`subject`), target, observation time, coverage and value.

| Kind | Source and scope | Reading the result |
|---|---|---|
| `hr.employment` | HR export revision and employee ID, dated at the extract time | Records active or terminated status. Stale and future-dated exports prevent a fresh database decision. |
| `entra.employee-id` | Microsoft Graph users lookup for the employee ID, dated at directory collection | A completed lookup can be matched, unmatched or ambiguous. An incomplete read yields unavailable coverage. This record appears when directory corroboration was requested. |
| `postgres.catalog-select` | Configured database source and exact schema/table pair, with the mapped role in the parent result | Reports the catalog SELECT decision. Partial coverage flags a traversal limit on the path explanation. A failed check has an unavailable result. A skipped check has no observation time. Login, network connectivity and actual data reads remain outside scope. |

Older assessments remain readable with their original evidence. The intake contract validates supplied observation records and checks that the PostgreSQL observation agrees with the enclosing assessment. [Connector contract](../packages/connector-sdk/observations.mjs)

In **Operations**, expand an employee's identity links to see which HR record, optional Entra account and PostgreSQL role supported the latest offboarding check. Links show the source and collection time. Review flags identify missing evidence or conflicting mappings. Employee keys are stable within an organization and relay source. The separate personal-data access report above checks approved business roles against observed database grants for classified tables.

### Save a personal-data review in Operations

Generate the review JSON using the current relay and owner-reviewed policy described above. Send that file to the control plane with a relay credential authorized for its source. Use HTTPS outside loopback.

```sh
curl --fail-with-body -H "Authorization: Bearer $RELAY_TOKEN" \
  -H 'Content-Type: application/json' --data-binary @/secure/review.json \
  "$CONTROL_URL/api/v1/access-reviews"
```

The receipt identifies the stored report. Retrying the same file returns the same receipt. In **Operations → Personal-data access reviews**, choose an assessment and expand an employee and table to inspect expected access, observed privileges, classification, exception and source evidence. After correcting a grant, collect and upload a fresh review. Select the earlier assessment for the same source and policy to compare outcomes. Check both policy versions when interpreting changes. A table omitted from the latest scope is labeled accordingly.

### Compare Saviynt approvals with observed access

The relay has a fixture-tested reader for Saviynt Enterprise Identity Cloud's runtime Analytics interface. A customer administrator must qualify the API version, response format, token permissions and analytics control in an authorized tenant before pilot use.

Create a read-only analytics control scoped to one PostgreSQL assessment source. Return one row per governance record and table, ordered by a stable unique record ID. Map Saviynt entitlement identifiers to exact database accounts and schema/table names using a data-owner-reviewed mapping. Include historical approvals and revocations as needed. The adapter calls `POST /ECM/api/v5/fetchRuntimeControlsDataV2` with `analyticsname`, `offset` and `max`; it expects a `results` array and a matching `totalcount` on every page. Configure the control to supply these aliases:

| Column | Expected value |
|---|---|
| recordId, employeeId | Unique governance record/table identifier and authoritative HR ID |
| account, schema, table | Exact PostgreSQL role, schema and table |
| entitlement, approvedRole | Entitlement label and business role recorded with the request |
| status | approved, revoked, pending or denied |
| expiresAt | ISO timestamp with timezone, or JSON null for no recorded expiry |

Supply the service account's current read-only token through `SAVIYNT_TOKEN`. Set `SAVIYNT_CONFIG` to the path of a local JSON file like this:

```json
{"origin":"https://tenant.example","source":"payments-primary","analyticsName":"PostgreSQL governance evidence"}
```

Run the existing access-report command and submit the report to Operations. Each employee/table row shows matching records beside the current HR role and observed grant. The owner's access policy still determines the outcome. A revoked or expired approval can coexist with an active database grant. A complete empty result means the configured control returned no match. Authentication failures, interrupted pagination, duplicate IDs and malformed responses mark governance evidence unavailable and discard partial pages. Each run reads a full snapshot. Collection time records when the relay read the analytics result; check the control's upstream refresh schedule separately.

### Use an enterprise identity provider for operator APIs

The app can verify signed OAuth access tokens issued by an OIDC identity provider. This mode supports one trusted issuer per installation. Register a dedicated API audience for ComplyOS. Configure the issuer to produce expiring RS256 or ES256 access tokens with the `at+jwt` type and the `iss`, `sub`, `aud`, `iat` and `exp` claims. Obtain the issuer and HTTPS signing-key URL from the provider's trusted discovery metadata. Providers that emit opaque access tokens or generic JWT headers require a compatible broker.

Create the organization first, provision named relay tokens for that organization, and create an administrator-managed membership file:

```json
{
  "issuer": "https://identity.example/realms/enterprise",
  "jwksUri": "https://identity.example/realms/enterprise/protocol/openid-connect/certs",
  "audience": "complyos-api",
  "members": [
    { "subject": "immutable-user-subject", "organization": "payments", "role": "reviewer" }
  ]
}
```

Set `AUTH_MODE=oidc` and `OIDC_CONFIG_FILE=/run/complyos/oidc.json` on the app. For Compose, add a read-only bind mount of the configuration directory to `/run/complyos` on the app service and recreate it. Use filesystem permissions that allow only administrators to change membership. A subject has one assignment per installation. Removing the entry or changing its role takes effect on the next API request. The analyst role also grants access to the configured model tools. Relay submissions continue to require named source-bound relay credentials.

With a short-lived access token for this API in the shell environment, request an assessment list:

```sh
curl --fail-with-body -H "Authorization: Bearer $ACCESS_TOKEN" "$CONTROL_URL/api/v1/assessments"
```

For dashboard sign-in, deploy a customer-managed OIDC login gateway in front of the app. The gateway owns the authorization-code flow, session cookies, logout and CSRF protections. Configure it to replace the Authorization header on operator requests with the signed API access token for the authenticated session. Route relay uploads separately so their named credentials reach the intake API. Validate the browser flow, token refresh, group changes and logout with the chosen provider before a shared rollout. The repository currently implements the token-verification side of this integration.

#### Qualify gateway login, refresh and logout

On the app, set `OIDC_GATEWAY_LOGIN_PATH` and `OIDC_GATEWAY_LOGOUT_PATH` to your gateway's same-origin action paths and recreate the app. For example, an oauth2-proxy deployment may expose `/oauth2/start` and `/oauth2/sign_out`. Configure the gateway's post-login destination as the dashboard and its post-logout destination as a signed-out page. Configure browser page requests to enter the login flow and unauthenticated operator API requests to return HTTP 401. The overview offers the configured login link after a 401 and the sign-out link in its header.

Use a pilot reviewer with a short access-token lifetime. Choose a timeout longer than the initial token lifetime plus the time needed for sign-in. From a workstation with Python Playwright and Chromium installed, run:

```sh
python scripts/qualify-oidc-gateway.py https://complyos.example payments reviewer --timeout 600
```

Complete login and any logout confirmation in the opened browser. The check starts with an empty browser context, verifies the expected organization and role, reads dashboard collection health, waits until the original access token expires and verifies a later expiry with the same session. It clicks the dashboard's sign-out link and checks that both operator APIs return 401. The session endpoint exposes the verified token expiry, organization and role to the current operator with caching disabled. The check does not print credentials, cookies or tokens. A successful run validates the gateway session at this application. Provider-wide logout and other applications' sessions require separate IdP verification.

### Evaluate an access review with Open Policy Agent

On the relay host, run an OPA 1.x server with the checked-in rule. Bind the pilot service to loopback. A remote deployment needs a trusted HTTPS service and access controls around its policy-management API.

```sh
opa run --server --addr=127.0.0.1:8181 policies/access-review/v1/policy.rego
```

In the relay shell set `OPA_ORIGIN=http://127.0.0.1:8181` and run the usual `node relay/access-report.mjs` command with the reviewed SOP and HR input. The relay first matches roles, grants and time-bound exceptions. It sends OPA only the expected permission, observed permission and active-exception flag for each row. The Rego rule classifies those inputs, including missing evidence. The relay requires one matching decision per row and the expected rule revision. A missing rule, outage or disagreement makes the command exit unsuccessfully before printing a report.

Successful reports include the evaluator path and revision alongside the owner's SOP ID and version. Upload the JSON as usual to see both in Operations. Existing reports remain readable. Leaving `OPA_ORIGIN` unset selects the built-in evaluator. To check a deployed decision endpoint against the full outcome matrix, run `TEST_OPA_ORIGIN=http://127.0.0.1:8181 node --test tests/opa-access-review.test.mjs`. Rule distribution and publication approvals remain administrator-managed.

### Approve a policy revision and replay a review

Apply migration 017 with the normal migration command. Use named or OIDC authentication and set `POLICY_APPROVERS` on the app to a JSON map from organization ID to permitted operator names (OIDC subjects in OIDC mode). For example, `{"payments":["payments-review"]}` grants the named payments reviewer publication rights in that organization. Recreate the app after changing the setting. Other authenticated reviewers can read their organization's registry and replay reports.

Review the versioned SOP JSON described above. To publish it immediately with a named operator, run the example below on an authorized workstation with jq installed. Curl prompts for the named operator's password. With OIDC, use the gateway's dedicated API access token as a Bearer credential instead. Use HTTPS outside loopback.

```sh
jq '{definition:.}' /secure/policy.json > /secure/approval.json
curl --fail-with-body -u payments-review -H 'Content-Type: application/json' \
  --data-binary @/secure/approval.json "$CONTROL_URL/api/v1/policy-registry"
```

For scheduled activation add an `effectiveAt` ISO timestamp with timezone beside `definition` before submission. Omit it for immediate activation. The receipt records the authenticated approver and server approval time. A revision is identified by organization, source, policy ID and version. To correct or supersede a revision, publish a new version. The database rejects backdating, duplicate versions and competing revisions at the same effective time.

List approved revisions with `GET /api/v1/policy-registry`. To obtain the currently effective definition for the relay, use an operator credential and the source and policy ID:

```sh
curl --fail-with-body -u payments-review --get --data-urlencode 'source=payments-primary' \
  --data-urlencode 'policy=KYC-ACCESS' "$CONTROL_URL/api/v1/policy-registry" -o /secure/effective-policy.json
```

After a successful download, use that file in the existing access-report command. In **Operations → Personal-data access reviews**, select a stored report and choose **Replay approved policy**. The server selects the latest revision effective at the report's collection timestamp, re-evaluates the retained employee status, business role, resource and observed privilege using the pinned v1 decision logic, and shows the recorded and replayed outcomes. Reports collected before the first effective approval show a coverage gap. This is a historical SOP comparison using retained observations. It performs no live collection or remote OPA execution. The following procedure automates delivery to enrolled relays.

### Deliver a signed access policy to relays

Use this mode for source-bound named relay credentials. Each relay runs a local OPA sidecar. OPA periodically pulls the approved SOP and its Rego evaluator as one RS256-signed archive. The control plane uses the relay credential to determine the organization and source.

1. On a restricted publishing host, install OPA 1.4.2 and create or provision an RSA release key. For example, run `openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out release-private.pem` under `umask 077`, then `openssl pkey -in release-private.pem -pubout -out release-public.pem`. Distribute the public key to relay hosts through your IT management system. Keep the private key on the signing host.
2. From the release checkout, sign the same SOP JSON submitted for approval. For scheduled revisions you can stage the archive ahead of activation.

   ```sh
   node scripts/sign-policy-bundle.mjs payments /secure/policy.json /secure/release-private.pem /secure/releases
   ```

3. Copy the resulting digest-named `.tar.gz` to the app's `.data/policy-bundles/` directory using an atomic rename on the destination filesystem. With Compose you can mount the release directory read-only at `/app/.data/policy-bundles`. All app replicas need access to the same archives. The server selects the archive whose organization and SOP match the currently effective registry revision.
4. On the relay host, export the HTTPS control-plane origin as `CONTROL_URL`, the source-bound bearer credential as `RELAY_TOKEN`, and the approved SOP ID as `POLICY_ID`. Run OPA locally under the relay service account.

   ```sh
   export POLICY_ID_ENCODED="$(node -p 'encodeURIComponent(process.env.POLICY_ID)')"
   opa run --server --addr=127.0.0.1:8181 --config-file relay/opa-bundles.yaml \
     --set-file keys.release.key=/etc/complyos/release-public.pem
   ```

5. In the collector environment set the same control URL, token and policy ID, plus `SOURCE_DATABASE_URL` and `OPA_ORIGIN=http://127.0.0.1:8181`. Generate the review and upload it through the existing access-review intake.

   ```sh
   node relay/access-report.mjs --signed-policy hr.json > review.json
   ```

OPA polls every 5–15 seconds and verifies the release signature before activation. Each managed review checks the active revision at the beginning and end of collection. If OPA still holds an older revision, the registry is unreachable, or the approved archive has yet to arrive, wait for publication and retry. Only submit output from a successful run. Existing file-based collection remains available.

### Investigate a personal-data access incident

Open **Access incidents** from the dashboard. Expand an incident to see the employee, database account, table, source, policy, finding count and collection dates. **View opening review** selects the original assessment below. After an administrator removes access, collect and upload another review of the same account and table. **View verification review** shows the evidence used to close the incident.

Repeated excess-access findings stay in one episode until a later, complete PostgreSQL check observes no scoped read grant and the policy expects none. Omitted rows, changed accounts, partial coverage, approved exceptions and policy changes that permit continued access leave the episode open. Conflicting reports at the same collection time cannot verify closure. Excess access detected after closure opens a new episode. Operations reconstructs this history from retained reviews in collection order, including reviews uploaded late.

With an individual named or OIDC operator account, expand an incident and choose **Take ownership**. The latest operator to take ownership becomes the owner. Use **Investigation** to record what you checked, or **Manual remediation** to record the change and its ticket reference. Select **Save activity**. Operations keeps each entry with its author and server timestamp. A manual remediation entry leaves the incident open until a subsequent access review verifies removal. A recurrence starts with an empty history and no owner. Apply migration 018 during upgrade to enable activity tracking.

### Review a proposed PostgreSQL grant removal

Apply migration 019 and update the relay before collecting a new access review. Configure `REMEDIATION_APPROVERS` on the application as an organization-to-user map, for example `{"payments":["security-reviewer"]}`. Use named operator identities or OIDC subjects. Recreate the application after changing its configuration.

1. In **Operations → Personal-data access reviews**, select the latest review and expand an excess-access finding. Choose **Propose removing direct SELECT** when the collector confirms a table-level grant to that account. The server binds the proposal to the stored employee, database role, schema, table, policy version and review receipt.
2. A different, authorized operator opens **Grant-removal proposals**, checks the source and target, and selects **View supporting review** to inspect the evidence. They can approve or reject the proposal once. The decision records their identity and timestamp.
3. Approval requires a complete observation from the past 24 hours and the latest review for that source and policy. A superseding or conflicting review requires collecting or selecting current evidence and filing a new proposal. When a registry revision is active, its version must match. Older collectors, inherited roles, table ownership and column-only permissions do not establish an eligible direct grant.
4. An administrator can handle an approved change through the organization's normal change process or use the executor described below. Record it as manual remediation and collect another review to verify effective access. Other grant paths may still provide access after a direct grant is removed.

### Execute an approved PostgreSQL grant removal

1. Apply control-plane migration 020 and update the read-only collector. Collect a fresh review with the new relay. Its evidence identifies the database by name and the table and role by their PostgreSQL object IDs.
2. Register a **separate executor relay** for the same organization and source. For example, run `COMPLYOS_ORGANIZATION_ID=payments node scripts/identity.mjs issue relay payments-executor finance-db`. Store its issued bearer token in the customer secret manager. On the app configure `REMEDIATION_EXECUTORS={"payments":["payments-executor"]}` and recreate the app.
3. In the source database, a DBA applies `relay/grant-executor-setup.sql`. Grant the dedicated executor database login USAGE on schema `complyos_executor` and SELECT and INSERT on `complyos_executor.grant_receipts`. The login also needs permission to lock each managed table and revoke its direct SELECT grants. Test those permissions on the intended tables. Keep the existing collection login read-only.
4. On the customer host configure `CONTROL_URL`, `EXECUTOR_TOKEN`, `EXECUTOR_SOURCE` (for example `finance-db`) and `EXECUTOR_DATABASE_URL`. Bind each executor to its intended database and keep this mapping stable across retries. Schedule `node relay/execute-grant.mjs` with your service scheduler. Each invocation handles at most one job. An idle queue exits successfully.
5. In **Operations → Grant-removal proposals**, a remediation approver selects **Queue approved removal**. The executor checks the current approval evidence, database object identities, ownership and column grants. It takes a brief exclusive table lock, rechecks the target and performs the typed revocation with RESTRICT. Dependent grants or insufficient privileges require DBA review.
6. **Awaiting verification** requests another access review from the independent collector. Run the usual read-only access-report and upload commands after execution. The proposal links the resulting review and shows **verified removed**, **access remains**, or **inconclusive**. An inherited or public grant can keep access open after the direct grant is removed.

The executor commits its receipt in the same target transaction as the privilege change. If reporting is interrupted, a subsequent invocation can reclaim the job after the two-minute lease expires and return the stored outcome. Recovery only reconciles the receipt. A missing receipt produces **needs review**. Investigate the target and collect fresh evidence before proposing another change.

### Schedule independent verification after execution

Apply control-plane migration 021. A successful execution receipt makes the proposal eligible for collection immediately. A separate read-only relay polls for its own source and policy. It uses the same configured HR scope, PostgreSQL login, policy and optional directory checks as the regular access review. The executor credential cannot claim this work.

On the collector host, run one poll with the usual collection arguments and the new leading flag:

```sh
node relay/access-report.mjs --verify-next /secure/policy.json /secure/hr-scope.json
```

The command exits quietly if no check is due. When work is available it collects fresh evidence and uploads the review. Operations links the receipt to the proposal. An interrupted run becomes eligible again after five minutes. An inconclusive review is eligible for a follow-up after fifteen minutes. A conclusive finding of remaining access stays open for investigation.

For continuous polling on Linux, install the release and dependencies in `/opt/complyos` and give the `complyos` service account read access to the collection inputs. Set these entries in a protected `/etc/complyos/verification.env` on that host:

```ini
CONTROL_URL=https://complyos.example.org
RELAY_TOKEN=<source-bound read-only relay token>
SOURCE_DATABASE_URL=<read-only PostgreSQL connection>
POLICY_INPUT=/secure/policy.json
HR_INPUT=/secure/hr-scope.json
SCOPE_INPUT=
DIRECTORY_FLAG=
```

Use an absolute CSV scope path in `SCOPE_INPUT` when the HR feed requires it. Set `DIRECTORY_FLAG=--entra` and configure the usual token for directory matching. For signed policies set `POLICY_INPUT=--signed-policy` and supply the existing OPA settings. The host needs Node.js 24 in the service PATH. Install and enable the timer once per configured collection scope (use separate service instances for additional scopes):

```sh
sudo install -m 0644 relay/systemd/complyos-verification.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now complyos-verification.timer
journalctl -u complyos-verification.service
```

The timer polls approximately once a minute. Other schedulers can run the same one-shot command.

### Find overdue verification requests

Apply migration 022. In **Operations → Grant-removal proposals**, choose **Show overdue verifications**. A removal is overdue when 15 minutes have elapsed since the executor recorded its result and the independent review is still missing or inconclusive. A retry keeps the original deadline. A conclusive review clears the overdue flag, including when it confirms that access remains. Inspect the incident for follow-up on retained access.

Expand a proposal to see the deadline, when a collector can next claim the work, and the **Verification collection history**. The history shows the latest 20 accepted claims with server timestamps, collector identities and retry reasons. A claim records that a collector picked up work. The linked post-change review provides the evidence of the outcome. On upgrade, only the last pre-upgrade claim time can be recovered. The list refreshes every minute while work is pending. Use **Refresh reviews** to check immediately.

### Notify the operator when verification is overdue

Apply migration 023 and run the collection monitor for each monitored organization. The monitor checks once a minute. If a grant removal still lacks conclusive independent evidence after 15 minutes, the operator who queued execution sees it under **Operations → Collection alerts → Verifications assigned to you**. The link opens the corresponding grant proposal. Other operators in the organization can see the assignee in the shared alert list.

To deliver notifications outside Operations, configure the existing signed monitor webhook with `ALERT_WEBHOOK_URL` and `ALERT_WEBHOOK_SECRET` before the monitor observes the transition. For events with `condition=verification_overdue`, route by the combination of `organizationId` and `recipient` (named login or OIDC subject). Use `proposalId` to link to `/operations/remediation#proposal-<proposalId>`. The receiver maps the operator identity to its email or messaging destination and deduplicates retries using `eventId`.

An overdue episode generates one opening event. Repeated sweeps, collector retries and inconclusive reviews keep the episode open. A conclusive review generates one resolution event with the review receipt in `verificationReview`. Read the result in the proposal: the overdue alert can clear while the employee still has access.
