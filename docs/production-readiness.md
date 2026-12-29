# Production readiness

Revised 29 December 2026. What exists today is in [status.md](status.md); the order things were built in is in [build-plan.md](build-plan.md) (all items done). This document says what is still missing before each kind of customer, and why.

## Verdict

| Stage | Ready? | Still needed |
| --- | --- | --- |
| Sales demo and expo | **Yes** | None. [Demo script](demo-script.md), [demo deck](expo/complyos-demo-5min.pptx) and [expo posters](expo/README.md). |
| Read-only pilot, one customer | **Yes, with conditions** | Single sign-on configured for the customer (1.4), branch protection on `main` (1.1), and each connector the pilot uses checked on the customer's own systems (1.9). |
| Paid launch (hosted) | **Close** | Connectors checked on real tenants (1.9), the relay image made public (2.11), self-service sign-up and billing (2.12). |
| Enterprise (banks, large finance) | **No** | SOC 2 Type I, external penetration test, data processing agreement (3.1), counsel's review of the DPDP mapping (3.10). |

## Launch checklist

✅ built and tested · 🟡 partly built · ⬜ not started. Items marked *needs access* cannot be finished from the code: they need repository admin rights, a customer's systems or an outside party.

### Stage 1 · Pilot

| # | Item | Status |
| --- | --- | --- |
| 1.1 | Protect `main`: require the CI checks and one review | ⬜ *needs access* (repository admin) |
| 1.2 | Nightly encrypted backup and a tested restore | ✅ Authenticated encryption (AES-256-GCM), restore tested in CI |
| 1.3 | HTTPS reverse proxy in front of the app | ✅ |
| 1.4 | Single sign-on for any shared installation | 🟡 OIDC and SAML with SCIM are built; to be configured for the pilot customer (*needs access*) |
| 1.5 | Secrets in a secrets manager, with a rotation procedure | 🟡 Credentials can live in the customer's own vault (AWS, Azure, HashiCorp, GCP); written rotation procedure for relay and executor tokens still to do; `COMPLYOS_SECRET_KEY` cannot be rotated yet |
| 1.6 | Structured logs with request IDs; tracing | ✅ JSON logs; OpenTelemetry tracing with personal data scrubbed |
| 1.7 | Rate limits | ✅ Shared across replicas |
| 1.8 | Runbook | ✅ [runbook.md](runbook.md) |
| 1.9 | Check each connector on real systems | ⬜ *needs access*. Every cloud and HR connector is tested against simulated APIs only; MySQL, SQL Server and PostgreSQL were tested on real servers |

### Stage 2 · Paid launch

| # | Item | Status |
| --- | --- | --- |
| 2.1 | AI policy-to-checklist agent with human approval | ✅ (90% accuracy target still to measure on real customer policies) |
| 2.2 | Leaver checks and two-person removal across systems | ✅ PostgreSQL, MySQL, SQL Server, Snowflake, Entra ID, Okta, Active Directory, AWS, GitHub |
| 2.3 | HR feeds | ✅ CSV, Zoho People, Workday, Darwinbox |
| 2.4 | Microsoft 365 sharing, app consents, data classification, protection state | ✅ |
| 2.5 | Laptops | ✅ Encryption and local admins from the agent, ManageEngine, Jamf; CrowdStrike for coverage. 🟡 The file data scan is not yet in the device-management installers |
| 2.6 | Access history and a cross-system investigator | ✅ |
| 2.7 | Signed audit report with coverage first, framework mapping and DPDP Rules 2025 | ✅ |
| 2.8 | Onboarding from the browser | ✅ Guided connections with setup steps, database connections by host and password, laptop installers for Intune, ManageEngine, Jamf, Kandji and Mosyle, relay download for internal systems ([customer onboarding](customer-onboarding.md)) |
| 2.9 | Teams own their systems | ✅ |
| 2.10 | Hosted stack per customer | ✅ One script per customer, with its own database and encryption key |
| 2.11 | Relay image customers can pull | ✅ Built, checked against PostgreSQL and published to GitHub Container Registry from `main`; packages pull it when `COMPLYOS_RELAY_IMAGE` is set. The package must be made public once on GitHub (*needs access*) |
| 2.12 | Self-service sign-up and billing | ⬜ Customers are created by us with a script |
| 2.13 | Detect confidential data leaving | ✅ Sign-ins from unmanaged devices and the Conditional Access gap (Entra ID), confidential, mass and leaver downloads (Microsoft 365), bulk reads of sensitive tables (PostgreSQL); tested against simulated APIs and a real PostgreSQL. ⬜ Laptop USB policy, Okta sign-ins, MySQL and SQL Server reads |

### Stage 3 · Enterprise

| # | Item | Status |
| --- | --- | --- |
| 3.1 | SOC 2 Type I, external penetration test, DPA | ⬜ *needs access* (outside parties) |
| 3.2 | Signed evidence vault, retention, legal hold | ✅ |
| 3.3 | SAML, SCIM, two-person approval on every removal | ✅ |
| 3.4 | Crash-safe remediation | ✅ |
| 3.5 | Go relay with key-pair enrollment and signed updates | ✅ |
| 3.6 | Data discovery with confidence tiers, volume estimates and canary tests | ✅ |
| 3.7 | Framework mapping (SOC 2, ISO 27001, PCI DSS, DPDP Act and Rules) | ✅ |
| 3.8 | High availability, metrics, load tests | ✅ |
| 3.9 | SIEM and ticketing (Splunk, Sentinel, ServiceNow, Jira) | ✅ Built; to be checked on customer instances |
| 3.10 | Legal review of the DPDP mapping and of employee-monitoring wording | ⬜ *needs access* (counsel) |

## Fixes from the external code review (30 November 2026)

| Finding | Fix |
| --- | --- |
| CI red on `main` | Hosted edge network declared external. Policy-replay test no longer races the database clock. HA and other CI scripts no longer fail on a broken pipe. |
| Audit freshness | Each source, device and HR export is tracked separately. A system is only as current as its oldest source. Enrolled laptops that never report count as missing. Saviynt is required once configured. Database unknowns are counted. Open sharing and laptop findings keep the fix step open. |
| Classification sampling | Random sampling per table, with sample sizes recorded. Single checksum-validated values (Aadhaar, PAN, GSTIN, cards, SSN, secrets) are reported. New GSTIN detector. The Python and JavaScript detectors are checked against shared test cases. |
| Long removals | Executors renew their lease while an action runs. |
| Relay request signing | Body capped at 16 MB before hashing. The signature is checked before the nonce is stored. |
| Evidence vault | Verification reads from one consistent snapshot. Optional copies of signed checkpoints outside the database (`VAULT_ANCHOR_DIR`). |

## AI robustness

Every AI feature follows the same rules. Each is enforced in code and covered by tests.

| Rule | How |
| --- | --- |
| AI never acts on its own | Agents can only read and recommend. Recommendations come from a fixed list and still go through two-person approval. |
| Answers are checked | Replies must match a JSON schema. One repair attempt, then the rule-based result is used and labelled. Plans can only use catalog checks and real document lines. Investigator findings without a valid tool citation are removed. |
| Personal data stays inside | A privacy guard inside the model client masks personal data and secrets in every message, for every feature, and cannot be turned off. People and accounts are aliases; team, group and policy names are reduced to the kind of access; notes are never sent; organization name lists can be masked with `AI_REDACT_TERMS_FILE`. A canary test plants personal data from SQL, AWS, GitHub, laptop scans and documents and proves none reaches the model. See [what the AI can see](operator-guide.md#what-the-ai-can-and-cannot-see). |
| Prompt injection has no effect | Tool results are marked as untrusted data, identifiers are aliased, and no model output can trigger an action. |
| Bounded cost and time | At most 6 model turns and 10 tool calls per investigation, 30–45 s timeouts, 90 s overall deadline. |
| Outages degrade gracefully | Retries with backoff on 429 and 5xx (honours `Retry-After`). Circuit breaker after 5 failures. `AI_DISABLED=1` turns every model call off. Rule fallbacks keep each feature working. |
| Everything is audited | Every AI request is logged per organization with who, what, model, outcome and time. The log is append-only for the app. |
| Accuracy is measured | `node scripts/eval-planner.mjs` scores the planner on labelled policies; CI guards the rule baseline (100% recall, 75% precision). Run it against your model with `EVAL_ENDPOINT`, `EVAL_MODEL`, `EVAL_KEY` and your own labelled SOPs in `EVAL_CASES`. |
| Provider choice | OpenAI-compatible endpoints (OpenAI, Azure OpenAI, vLLM, Ollama) and the Anthropic Messages API. Only models approved per organization can be used. |

## Risks

- **Connectors not yet run on real tenants.** Each one must be checked on the pilot customer's systems before results are relied on (1.9). Expect small differences in field names, especially Darwinbox and Workday, which differ per tenant.
- **Laptop installers not yet run on real machines.** The Windows installer has not run on Windows, and the macOS agent ran with stand-ins for the macOS tools. Test both on one machine each before a rollout.
- **Direct connections hold customer credentials.** They are encrypted with a key unique to each customer, but customers who require credentials to stay in their own account should use a relay. Losing `COMPLYOS_SECRET_KEY` makes stored connections unusable: back it up with the database.
- **Employee monitoring.** Laptop checks and any future activity checks need the customer to tell employees what is monitored (see [customer onboarding](customer-onboarding.md#tell-employees-what-is-monitored)).
- **Security questionnaires.** Customers will send them early. Start SOC 2 readiness alongside the pilot.
