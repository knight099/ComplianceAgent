# Build plan

Final order of work agreed on 1 December 2026. It merges the remaining architecture items with the ideas from the *Data Discovery and Classification v1 design brief*. Items are built in this order. Each one ships with automated tests (simulated APIs where a real system is needed) and passing CI. Qualification on real tenants is tracked separately in [production-readiness.md](production-readiness.md).

Status: ✅ done · 🔨 in progress · ⬜ not started

## Phase A · Discovery numbers an auditor can defend (about 1.5 weeks)

| # | Item | Done when |
| --- | --- | --- |
| A1 ✅ | **Confidence tiers.** Each match is graded:<br>- *low*: pattern only;<br>- *medium*: validated by checksum or strict structure, or by context;<br>- *high*: validated and confirmed by context, such as the column name or a nearby word ("Aadhaar", "PAN", "IFSC"…).<br>Headline numbers count only *high*; everything else is "candidate, needs review". The same rules run in the relay (JavaScript) and on laptops (Python). | Database classification, laptop scans and the report show counts per tier; shared test cases pass in both languages |
| A2 ✅ | **Volume with an interval.** For database columns, the estimate is rows holding at least one identifier = match rate in the sample × row count, with a 95% interval. The unit is rows, not people. | Each classified column shows an estimate and interval; the estimator matches exact counts on test tables |
| A3 ✅ | **Ruleset version and golden corpus.** Every scan and classification is stamped with the detector ruleset version. A generated corpus of about 10,000 records includes valid identifiers and adversarial negatives: SKUs, barcodes, invoice numbers, +91 phone numbers, numeric keys, and Aadhaar-shaped numbers that fail Verhoeff. A harness prints precision and recall per identifier, and CI fails if they drop. | `node scripts/eval-detectors.mjs` reports per-identifier precision and recall; CI guards a baseline |
| A4 ✅ | **Missing detectors.** IFSC in values, date of birth, and an address next to a strong identifier. Also an IBAN mod-97 check and Indian mobile context. | In the shared cases and the corpus |

## Phase B · Close the open architecture gaps (about 1.5 weeks)

| # | Item | Done when |
| --- | --- | --- |
| B1 ✅ | **Access history.** Dated records of each person's access across HR, Entra, AWS, GitHub and PostgreSQL. Answers "who could read payroll on 1 October?" through an API, with a timeline on the person's page. | Point-in-time query tested; the Access Graph box turns green |
| B2 ✅ | **AWS removal, remaining paths.** Role trust policies, federated access, MFA devices, service-specific credentials and SSH keys, and disabling the Identity Center user. The re-check covers the same paths. | Simulated AWS end to end; audit finding 8 closed |
| B3 ✅ | **Presentation upgrades.** Show the ServiceNow/Jira ticket, the public-link removal, the signed report with framework coverage, the laptop data scan and the confidence tiers. | Presentation walk-through passes with no errors |

## Phase B+ · Credentials, teams and more systems (added 1 December 2026)

| # | Item | Done when |
| --- | --- | --- |
| B4 ✅ | **Credentials stay in the customer's account.** Every credential for a connection (database, AWS, Microsoft 365, Entra, ManageEngine, Zoho and others) is a *reference*, resolved only on the relay inside the customer's network:<br>- their AWS Secrets Manager;<br>- Azure Key Vault;<br>- HashiCorp Vault;<br>- an environment variable;<br>- a file;<br>- an encrypted local store on the relay host.<br>ComplyOS stores the reference, never the value. Values are kept out of logs and reports. | Relay commands accept `secret://` references; ComplyOS refuses anything that looks like a raw credential; tests prove no value reaches the server |
| B5 ✅ | **Teams own their systems.** For example IT owns laptops and ManageEngine, HR owns the payroll database and Zoho People, Engineering owns GitHub.<br>- A team's *connection managers* can connect and manage their team's systems without being organization admins.<br>- Team members see compliance for their own systems; admins see everything. | Team-scoped connections, findings and reports enforced in the API, with isolation tests |
| B6 ✅ | **ManageEngine Endpoint Central (Zoho) connector:** laptop inventory, BitLocker/FileVault state and last check-in, feeding the laptop checks and the coverage count | Simulated API tests; laptops from ManageEngine appear in the audit |
| B7 ✅ | **Zoho People connector (HR):** employees and leavers, as an HR source beside the CSV export | Simulated API tests; Zoho leavers drive the leaver checks |

## Phase C · Coverage, protection and exposure (about 2 weeks)

| # | Item | Done when |
| --- | --- | --- |
| C1 ✅ | **Coverage with a denominator.** Reports open with "scanned X of an estimated Y systems". The estimate draws on enrolled devices, directory devices and connected sources. A canary test mode checks for records the customer planted. | Coverage section first in the audit report; canary test passes |
| C2 ✅ | **Shadow SaaS inventory.** Apps with OAuth access to the tenant and their scopes, from Entra (`oauth2PermissionGrants`, service principals). | Findings for high-risk scopes |
| C3 ✅ | **Protection state as its own signal.**<br>- Database: TLS, encryption settings, and whether a sensitive column is masked.<br>- Files: password-protected Office and PDF files.<br>- Shares: access lists.<br>- S3: default encryption.<br>Content says *what* data is there; protection says *how exposed* it is. | Shown beside each sensitive location |
| C4 ✅ | **Keyed value hash, deduplication, environment split.** An HMAC of each match with a per-installation secret (never a plain hash, which can be brute-forced). Duplicate files are removed by content hash. Production, backup, test and archive locations are reported separately. | Duplicate copies counted once; test fixtures do not inflate headline numbers |
| C5 ✅ | **DPDP Rules 2025 controls.**<br>- Rule 6 safeguards: encryption or masking, access control, logging and monitoring, backups, one-year log retention.<br>- Breach notice within 72 hours.<br>- A breach-impact estimate per system.<br>Legal facts are to be confirmed by counsel before customer use. | DPDP framework extended; impact estimate in the report |

## Phase D · More systems and smarter AI (about 4 weeks)

| # | Item |
| --- | --- |
| D1 ✅ | MySQL connector: grants, classification, two-person removal, re-check |
| D2 ✅ | SQL Server connector (same scope) |
| D3 ✅ | Okta connector: leavers, groups and apps, suspension (reversible) with session clearing |
| D4 ✅ | On-premises Active Directory connector (LDAP): leavers, groups, disabling accounts |
| D5 ✅ | AI investigator across all systems, using the access history (B1) |
| D6 ✅ | AI on metadata only: suggest classifications from column and table names; sort medium-confidence hits into template, test data or real record, using redacted context only |

## Phase E · Breadth and operations (about 3 weeks)

| # | Item |
| --- | --- |
| E1 ✅ | Snowflake connector: leavers with roles, classification with masking policies, two-person disable (SQL API, key-pair JWT) |
| E2 ✅ | Workday and Darwinbox HR connectors |
| E3 ✅ | Jamf and CrowdStrike laptop evidence |
| E4 ✅ | OpenTelemetry tracing across app, relay and monitor |
| E5 ✅ | Shared rate limits across replicas (PostgreSQL) |
| E6 ✅ | Authenticated backup encryption (AES-256-GCM stream, scrypt; tamper, truncation and reordering detected before restore) |
| E7 ✅ | Load-test scripts (k6), ready for a production-size server: smoke, production and stress profiles with thresholds; smoke run in CI ([load-testing.md](load-testing.md)) |

## Not code (in parallel)

- Live qualification on a pilot tenant or trial accounts: Entra/M365, AWS, GitHub, Splunk, ServiceNow, Jira.
- External penetration test.
- SOC 2 Type I.
