# Onboarding a customer

How a customer goes from a signed contract to their first audit without seeing this repository. Everything below happens in the browser, in their own consoles (Microsoft, Okta, GitHub, their HR system) and in the device-management tool their IT team already uses.

## What the customer gets

| | Hosted (we run it) | Self-hosted (in their network) |
| --- | --- | --- |
| Address | `https://<customer>.complyos.<your-domain>` | Their own address |
| Who installs ComplyOS | We do: `scripts/hosted/tenant.sh create <customer>` | Their IT, with the install package we send (`./setup.sh`) |
| Internal databases | Through a relay they download from the app, or directly if the database is reachable from the internet | Directly (the server is inside their network) or through a relay |
| Where stored credentials live | Encrypted with a key unique to their stack | Encrypted with a key on their own server |

## Day 0: account

1. We create their stack (hosted) or send the install package (self-hosted).
2. We create their first administrator and send the sign-in link. With single sign-on, they connect their identity provider in Settings → Single sign-on, and SCIM creates their people.

## Day 1: connect systems (Integrations page, about one hour)

The page opens with a checklist. For each system it shows what ComplyOS reads, the exact steps in that system's own console, and the fields to fill in. Every connection runs its first check immediately and says in plain words if something is wrong.

| Step | Who at the customer | What they do | Time |
| --- | --- | --- | --- |
| 1. HR | HR systems admin | Zoho People: create a Self Client and paste client ID, secret and code. Workday: share a report with an integration user. Darwinbox: ask for API keys. | 10–30 min |
| 2. Identity | IT / Microsoft admin | One Entra app registration with `User.Read.All` (and `Sites.Read.All`, `Files.Read.All` for Microsoft 365), admin consent, paste tenant ID, client ID and secret. Okta: a read-only admin's API token. | 10 min |
| 3. Code | Engineering lead | GitHub fine-grained token with Members: Read-only, then paste who is who (employee ID to GitHub login). | 10 min |
| 4. Databases | DBA | Run the SQL shown on the page to create a read-only login. Then either connect directly (host, port, database, user, password), or download the relay and start it on a server inside the network. | 15 min each |
| 5. Laptops | Endpoint / IT team | Create the installer, then push it with Intune, ManageEngine Endpoint Central, Jamf, Kandji or Mosyle. Laptops enroll themselves and appear within an hour. | 15 min + rollout |

Teams can own their part: an administrator creates teams (IT, HR, Engineering) in My teams, and each team's managers connect their own systems.

**Optional, the same day: data leaving the company.** On the Entra ID, Microsoft 365 and PostgreSQL connections, set **Activity checks** to On and add the extra read-only permission each one lists. Findings appear under **Operations → Data leaving**: sign-ins from personal devices, downloads of confidential files, mass downloads, downloads by people who have left, and bulk reads of sensitive tables. Tell employees first (see below).

## Day 2: first audit

1. Audit → upload their policies (exit procedure, data protection policy). ComplyOS proposes the checks; a person approves the plan.
2. The checks run against what is connected. Findings appear with owners; removals need two people.
3. Reports → signed audit report for their auditor.

## What to tell the customer about their data

- Every connection is read-only. Nothing changes in their systems unless two of their people approve a specific removal.
- Values (salaries, Aadhaar numbers, file contents) are checked where they are and never stored: only names, categories and counts.
- Direct connections keep the credential encrypted in ComplyOS. If a credential must never leave their network, use the relay: they keep the password, or a reference to their own vault, on their own server.
- The laptop agent reads disk encryption and local administrators only. It does not read files, browsing or e-mail.

## Tell employees what is monitored

Before the laptop agent or any activity check goes live, the customer must tell its employees what is checked, why, and who can see the results. Under the DPDP Act the customer is the data fiduciary for its employees' data, and labour law and works agreements in some countries require notice or consultation. ComplyOS keeps what it collects to the minimum: settings, permissions and counts, never file contents, messages or browsing. But employees should still hear it from their employer first.

Give the customer this text to adapt (have their counsel review it):

> **Security and compliance checks on company systems and laptops**
>
> To protect customer and employee data and to meet our legal obligations, [Company] uses ComplyOS to check our systems and company laptops.
>
> - **On company laptops** it checks, every hour, whether the disk is encrypted and who has administrator rights. [If enabled: In folders chosen by IT it counts files that contain personal data or passwords, such as ID or card numbers. The contents are checked on the laptop and never sent.] It does not read your e-mail, messages, browsing or other files.
> - **In company systems** (directory, cloud, databases, file sharing) it checks who has access to what, and finds access that should have been removed, for example after someone leaves.
> - **Who sees the results:** the security and compliance team, and our auditors. Any change to access needs two people to approve it.
> - **How long results are kept:** [retention period].
> - **Questions:** [contact].

Record when and how the notice was given; auditors may ask for it.

## When something does not work

The connection row says why, in plain words, and retries within the hour:

| Message | Usual cause |
| --- | --- |
| "the client secret is wrong or expired" | Microsoft client secret expired (they last up to 24 months): create a new one and reconnect |
| "Zoho did not accept the code" | The generated code is valid for 10 minutes: generate a new one |
| "points to a private address. For a system inside your network, use a relay." | The database is internal: download the relay |
| `docker compose up` cannot pull the relay image | The relay host needs outbound HTTPS to `ghcr.io`. Or the operator leaves `COMPLYOS_RELAY_IMAGE` empty, and the package then builds the image on the host (needs the npm registry instead). |
| "Incomplete collection: … HTTP 403" | The credential lacks a permission: check the steps on the page |
| A laptop never appears | The installer was not run as SYSTEM/root, or the deployment was stopped or used up |
