# What is built today

Status of `main` on 30 November 2026, mapped onto the target architecture. For what comes next, see the [production readiness plan](production-readiness.md).

![ComplyOS architecture coloured by build status](diagrams/architecture-status.svg)

**Status words used below**

- **Live**: works against a real system and is covered by automated tests.
- **Fixture-tested**: code is complete and tested against recorded API responses. It has not yet been qualified on a real customer tenant.
- **Import only**: evidence can be imported from a CLI or scanner output, but it does not feed access reviews or findings.
- **Demo only**: shown in the guided demo with sample data. No product code exists.
- **Not started**.

## Connections (enterprise systems)

| Layer in diagram | System | Status | Where |
| --- | --- | --- | --- |
| HR / IAM | HR export (CSV or JSON, any HRIS) | Live | `connectors/hr` |
| HR / IAM | Microsoft Entra ID (employee-ID match, leaver account check) | Fixture-tested | `connectors/entra`, `relay/entra-access.mjs` |
| HR / IAM | Saviynt (approvals, exceptions) | Fixture-tested | `connectors/saviynt` |
| HR / IAM | Workday, Darwinbox APIs | Not started (use CSV export) | |
| HR / IAM | Okta, on-premises Active Directory, SailPoint | Not started | |
| Databases | PostgreSQL (grants, inherited roles, column grants) | Live | `connectors/postgres` |
| Databases | MySQL, SQL Server, Oracle, Snowflake, BigQuery | Not started | |
| Cloud / SaaS | AWS IAM (sandbox group membership) | Import only | `scripts/evidence.mjs aws` |
| Cloud / SaaS | GitHub (branch protection) | Import only | `scripts/evidence.mjs github` |
| Cloud / SaaS | GitHub leaver access (org members, outside collaborators, invitations, teams), uploaded to Operations | Fixture-tested | `connectors/github`, `relay/github-access.mjs --upload` |
| Cloud / SaaS | AWS IAM leaver access (IAM users, active access keys, console passwords, groups, policies), uploaded to Operations | Fixture-tested | `connectors/aws`, `relay/aws-access.mjs --upload` |
| Cloud / SaaS | Trivy, Prowler scan results | Import only | `scripts/evidence.mjs` |
| Cloud / SaaS | AWS IAM Identity Center (SSO) assignments and groups, assumable IAM roles, S3 bucket policies, SSO removal | Built, tested with simulated AWS CLI output | `relay/aws-access.mjs --sso --s3` |
| Cloud / SaaS | GitHub per-repository direct access and pending repository invitations, invitation cancellation on removal | Built, tested with simulated GitHub API | `relay/github-access.mjs --repos` |
| Cloud / SaaS | Microsoft 365: files shared with "Anyone with the link", personal data inside them (read on the relay), two-person link removal and re-scan verification | Built, tested with a simulated Graph API | `connectors/m365`, `relay/m365-sharing.mjs --upload`, Operations → Files shared with anyone |
| Endpoints | Microsoft Intune (encryption, check-in) | Fixture-tested | `connectors/intune` |
| Endpoints | Windows collector (local admins, BitLocker) | Live | `collectors/windows.ps1` |
| Endpoints | Linux collector (sudo and wheel members) | Live | `collectors/linux.py` |
| Endpoints | Content scan: personal data and secrets in documents, Office files, PDFs, code and (with OCR) images on Linux, macOS and Windows; only categories and counts are sent | Live, tested end to end in Docker | `collectors/content_scan.py`, Operations → Laptop data scan |
| Endpoints | macOS collector (FileVault, admin group) with launchd installer | Built, tested with simulated macOS tools | `collectors/macos.py`, `collectors/install-macos.sh` |
| Endpoints | Jamf, CrowdStrike, Defender | Not started | |
| Alerts out | Signed webhook (to SIEM, Slack and similar) | Live | `lib/alert-webhook.mjs` |
| Alerts out | Splunk (HEC) and Microsoft Sentinel (Logs Ingestion API): evidence-vault and alert event stream. ServiceNow and Jira: tickets for alerts and removals that update and close themselves. | Built, tested end to end with simulated APIs | `lib/integrations.mjs`, `lib/integration-sync.mjs`, Settings → SIEM and ticketing |

## Agents and background workers

| Agent | What it does | Status |
| --- | --- | --- |
| Relay (Node) | Runs inside the customer network. Reads HR, Entra and PostgreSQL read-only, builds the assessment, queues it encrypted and uploads it. | Live · `relay/run.mjs` |
| Access report agent | Compares observed grants with the approved policy and exceptions. Can use the OPA rule and signed policy bundles. | Live · `relay/access-report.mjs` |
| Grant executor | Removes one approved PostgreSQL SELECT grant with a scoped credential and writes a receipt. | Live · `relay/execute-grant.mjs` |
| Access removal executor | Removes a leaver's GitHub membership, deactivates AWS IAM keys and console password, or disables an Entra account after two-person approval, then triggers an independent re-check. | Built; end-to-end tested with simulated GitHub/AWS/Entra APIs · `relay/remove-access.mjs` |
| Verification collector | After a change, collects fresh read-only evidence on a timer and closes or reopens the case. | Live · `relay/systemd/complyos-verification.*` |
| Collection monitor | Flags stale or failed sources and overdue verifications, sends signed webhooks. | Live · `scripts/collection-monitor.mjs` |
| Endpoint collectors | Hourly signed device evidence from Linux and Windows, plus a daily content scan of IT-approved folders. | Live · `collectors/` |
| Evidence worker | Periodically imports AWS and GitHub CLI evidence. | Import only · `scripts/worker.mjs` |
| Laptop audit | Reconciles Intune devices with the issued-laptop inventory. | Fixture-tested · `relay/laptop-audit.mjs` |
| AI summary | Explains assessment counts with the customer’s chosen model. Only aggregate numbers are sent. | Live · `lib/ai.mjs` |
| AI policy-to-checklist agent | Reads SOPs and regulations and proposes checks from a fixed catalog, each citing a real document line. Masks personal identifiers before sending text to the model and falls back to rules. | Live · `lib/policy-planner.mjs`, **Policies** page (`/audit-plan`) |
| AI investigator | Tool-using agent for one access incident. Reads evidence through six read-only tools, including GitHub and AWS leaver results, sees people and accounts only as aliases, must cite tool results for every finding and can only recommend actions from a fixed list. Falls back to a rule investigation. | Built, tested with simulated models · `lib/agent/investigator.mjs`, **Investigate** on each incident |
| Model client | Shared by every AI feature: OpenAI-compatible and Anthropic APIs, retries with backoff, timeouts, circuit breaker, `AI_DISABLED` kill switch, schema-checked JSON with one repair attempt. | Live · `lib/agent/model-client.mjs` |
| AI activity log | Records every AI request (who, what, model, outcome, time). No prompts, replies or keys. Per-organization isolation. | Live · Operations → AI activity log |
| Go relay | Single binary for Linux, macOS and Windows: key-pair enrollment, signed requests, encrypted offline queue, native GitHub and Entra connectors, vendor-signed self-update. | Built; end-to-end tested with the real binary · `agent/` |

## Intelligence engine modules

| Module | Built | Missing |
| --- | --- | --- |
| Data discovery | Laptop content scan finds personal data and secrets in files and code. Data owner labels database tables in `policy.json`. | Classification of other databases (MySQL, SQL Server, Snowflake) and cloud storage (S3). |
| Access graph | PostgreSQL role and grant paths, stored per assessment, with row-level security. | Graph across HR, Entra, AWS, GitHub. Time-travel queries. |
| Policy engine | Policy-to-checklist agent (AI or rules) with citations. JSON evaluator, OPA Rego rule, approved policy registry with effective dates, signed bundles delivered to relays, historical replay. | Rules for controls other than personal-data access. |
| AI investigator | Incident investigation agent with read-only tools, aliases, citations and proposal-only actions. Aggregate summaries. Audit trail of all AI calls. Planner accuracy harness. | Qualification against a live model on real incidents. Investigation across systems beyond PostgreSQL. |
| Risk detection and evidence store | Access incidents, owners and notes, collection alerts, evidence receipts, per-organization isolation, and an evidence vault: database-enforced hash chain over all evidence and decisions, signed checkpoints, auditor export and offline verification. | — |

## Outcomes

| Outcome | Built | Missing |
| --- | --- | --- |
| Detect and explain | PostgreSQL findings with grant paths, HR and Entra evidence, policy and exception shown in Operations. | Findings for other systems in the same view. |
| Approve and fix | Evidence-bound proposal, second-person approval, queued execution, receipts, retry. | Actions for Entra, AWS, GitHub, Microsoft 365. Approval expiry. Durable workflow engine. |
| Verify and report | Independent recheck, overdue alerts, assessment comparison, JSON export, and a signed PDF audit report (Ed25519) with an evidence index, report register and in-app and offline verification. | — |

## Platform

| Area | Status |
| --- | --- |
| Multi-organization isolation | PostgreSQL row-level security on all collected data, integration-tested. |
| Sign-in | Shared password for local use, individual accounts, OIDC tokens, and SAML single sign-on with SCIM user provisioning (Okta, Entra ID and others). |
| CI | Six checks on every pull request and push to `main`: tests, build, PostgreSQL isolation, Compose restart, dependency audit, secret scan. |
| Container | Multi-stage image, runs as a non-root user, `/api/health` probe with database check, security headers. |
| Deployment | Single install with Docker Compose, or hosted: one isolated stack per customer behind a shared HTTPS edge, created, upgraded, backed up, restored and removed with `scripts/hosted/tenant.sh` (lifecycle tested in CI). High availability with replicas, monitor failover and a managed database (docs/high-availability.md). |
| Observability | JSON logs with request IDs, Prometheus app metrics, Caddy HTTP metrics, 13 alert rules, collection health alerts. No distributed tracing. |
| Abuse protection | Per-client rate limits on write routes. |
