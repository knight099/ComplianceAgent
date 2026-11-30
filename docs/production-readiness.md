# Production readiness and build plan

Revised 30 November 2026. What exists today is in [status.md](status.md). This document says what is missing for each launch stage and in which order to build it.

## Verdict

| Stage | Ready? | Blocking items |
| --- | --- | --- |
| Sales demo | **Yes** | None. Use the [demo script](demo-script.md). |
| Read-only pilot, one customer, PostgreSQL | **Yes, with conditions** | OIDC sign-in configured for the customer, branch protection on `main`, live Entra/Intune qualification. |
| Paid launch | **No** | Hosted offering, self-service onboarding, real cloud and Microsoft 365 connectors, auditor report. |
| Enterprise (banks, large finance) | **No** | SOC 2, penetration test, signed evidence vault, SSO/SCIM, high availability. |

## Done in this revision

- `/api/health` endpoint. It returns `200` when the app and database respond and `503` otherwise, with no internal details.
- Multi-stage Docker image with development dependencies removed. It runs as the unprivileged `node` user and has a container `HEALTHCHECK`.
- Security headers on every response: `nosniff`, frame denial, no referrer, HSTS and a restricted permissions policy. The `X-Powered-By` header is removed.
- Compose restarts the app and monitor automatically. Only the app container is health-checked.
- The CI Compose test now also checks the health endpoint and that the app does not run as root.

**Upgrade note for existing installations.** The app now runs as a non-root user. If the `evidence` volume was created by an earlier version, give it to that user once:

```sh
docker compose run --rm --user root --entrypoint chown app -R node:node /app/.data
```

## Launch checklist

✅ = built and tested. 🟡 = partly built. Items 1.2, 1.3, 1.6, 1.7 and 1.8 were verified in Docker: HTTPS through Caddy, `429` after the limit, request IDs in JSON logs, and a backup-then-restore round trip that brought back the backed-up data. Item 2.1 is available on the **Policies** page and `POST /api/v1/audit-plans`. Measure its accuracy with `node scripts/eval-planner.mjs` (see [AI robustness](#ai-robustness)); the 90% target still needs checking on real customer SOPs.

Items 1.1, 1.4, 1.5 and 1.9 need repository admin rights or customer systems, so they cannot be completed from the code alone.

### Stage 1 · Pilot (target: 2–3 weeks)

| # | Item | Owner | Done when |
| --- | --- | --- | --- |
| 1.1 | Protect `main`: require the six CI checks and one review | Repo admin | A failing check blocks merge |
| 1.2 ✅ | Nightly encrypted PostgreSQL backup and a tested restore | Platform | Restore of last night’s backup brings back assessments and incidents |
| 1.3 ✅ | HTTPS reverse proxy (Caddy or nginx) in front of the app | Platform | App reachable only on 443; port 3000 is loopback only (already the case) |
| 1.4 | OIDC by default for any shared installation | Platform | `AUTH_MODE=oidc` in the pilot; shared password only on laptops |
| 1.5 | Secrets from a secrets manager, with a rotation procedure for relay and executor tokens | Platform | Rotating a relay token takes under 10 minutes, documented |
| 1.6 ✅ | Structured JSON logs with request IDs and error reporting | Engineering | An error in a route shows up with its request ID |
| 1.7 ✅ | Rate limits on relay, device and AI routes | Engineering | Bursts get `429`, normal relay schedules are unaffected |
| 1.8 ✅ | One-page runbook: install, upgrade, backup, restore, rotate, contacts | Engineering | A new engineer upgrades a test install using only the runbook |
| 1.9 | Qualify Entra and Intune on the pilot customer’s tenant | Engineering + customer IT | Live results match the customer’s own export |

### Stage 2 · Paid launch (target: 2–3 months)

The guided demo promises these. Build them first so the product matches the demo.

| # | Item | Done when |
| --- | --- | --- |
| 2.1 ✅ | **AI policy-to-checklist agent.** Uses the customer’s model to read SOPs and regulations, proposes checks with line citations, and keeps the existing human approval. The keyword planner stays as the fallback. | On 10 real SOPs, at least 90% of checks cite the correct clause, and a reviewer approves before anything runs |
| 2.2 🟡 | **AWS IAM connector** (users, roles, groups, S3 bucket policies) feeding access reviews. IAM users, keys, console passwords, groups and policies are built, fixture-tested and shown in Operations and to the investigator. Identity Center (SSO), assumable roles and S3 bucket policies are now covered too. Still to do: live qualification. | A leaver’s AWS role appears as a finding next to the PostgreSQL grant |
| 2.3 🟡 | **GitHub connector** (org, team and repository access). Built, fixture-tested, uploaded to Operations and read by the investigator. Per-repository access, invitations and the removal action are now covered too. Still to do: qualification on a real organization. | Same as above for GitHub |
| 2.4 ✅ | **Microsoft 365 connector** (SharePoint and OneDrive sharing links, sensitivity labels) | A public link on a labelled file becomes a finding |
| 2.5 ✅ | **Entra remediation action** (remove group membership, disable account) through the same two-person flow | A leaver’s Entra access is removed and independently verified |
| 2.6 ✅ | **Cross-system access graph** linking one person across HR, Entra, AWS, GitHub and PostgreSQL | The fix page lists all of a leaver’s access from real data |
| 2.7 ✅ | **Auditor PDF report** generated on the server with an evidence hash | Auditor can check the PDF against stored evidence |
| 2.8 ✅ | **Self-service onboarding**: create organization, invite operators, issue relay tokens, connect sources in the UI | A new customer reaches a first assessment without CLI commands |
| 2.9 ✅ | **Live workspace uses the demo flow**: policies, plan, audit, findings, fix, report with real APIs | The real app and the demo look and work the same |
| 2.10 ✅ | **Hosted control plane** per customer, relay stays in the customer network | New customer environment created from a script in under an hour |

### Stage 3 · Enterprise (target: 4–6 months)

| # | Item |
| --- | --- |
| 3.1 | SOC 2 Type I, external penetration test, DPA and retention settings |
| 3.2 ✅ | Signed evidence vault: hash-chained evidence and decisions, signed checkpoints, auditor export and offline verification. Retention periods per evidence type and legal holds, with deletions recorded in the vault. |
| 3.3 ✅ | SAML single sign-on (signature, audience, validity and replay checks; database-backed sessions) and SCIM 2.0 provisioning with immediate deprovisioning; two-person approval on every removal type. |
| 3.4 ✅ | Crash-safe remediation: approval expiry, leased execution with an attempt journal, abandoned-attempt detection and idempotent retries, all recorded in the evidence vault. A separate workflow engine (Temporal) is not needed at current scale. |
| 3.5 ✅ | Go relay (single binary, five platforms) with key-pair enrollment, signed requests with replay protection, revocation, encrypted offline spool and vendor-signed updates; macOS posture collector and launchd installer. |
| 3.6 ✅ | Data discovery: automatic classification of PostgreSQL tables and SharePoint/OneDrive libraries on the relay (names and sampled values, categories only), with unreviewed sensitive tables flagged. |
| 3.7 ✅ | Framework mapping: SOC 2, ISO 27001:2022, PCI DSS 4.0 and DPDP built in, with live coverage in the app and audit report; RBI and other frameworks via organization-uploaded mappings (template provided). |
| 3.8 ✅ | High availability: stateless replicas behind a health-checked load balancer, monitor failover, database-backed device keys, documented RPO/RTO with managed PostgreSQL; Prometheus metrics, Caddy HTTP metrics and 12 alert rules; failover tested in CI with zero failed requests. Distributed tracing not added. |
| 3.9 ✅ | Native SIEM and ticketing: Splunk HEC and Sentinel (Logs Ingestion API, ARM template) receive the evidence-vault and alert stream. ServiceNow and Jira tickets follow every alert and removal to closure, without duplicates after a crash. Retries back off, and status shows in Settings and metrics. Still to do: qualification on customer instances. |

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

- **Connectors not yet run on real tenants.** GitHub, AWS, Entra, Intune, Saviynt and Microsoft 365 are built and tested against simulated APIs. Qualify each on the pilot customer's accounts before relying on it.
- **Fixture-tested connectors.** Entra, Intune and Saviynt have not run against a live tenant. Qualify them during the pilot (item 1.9).
- **Single host.** Backups exist but must be copied off the host every night (see the [runbook](runbook.md#back-up)).
- **Two front ends.** The guided demo and the live Operations page differ. Item 2.9 merges them.
- **Security tool, security review.** Customers will send security questionnaires early. Start SOC 2 readiness alongside the pilot.
