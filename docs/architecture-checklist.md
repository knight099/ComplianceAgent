# ComplyOS architecture implementation checklist

Read top down alongside the [2.0 system design](complyos-2-system-design.md). Each checkbox describes an independently verifiable capability. A checked pilot capability applies to the stated scope. Diagrams, illustrative metrics and simulated workflow stages describe product intent.

## 1–3. Platform, stack and application domains

- [x] Run a Next.js operator application, PostgreSQL control plane, customer-side collector and independent collection monitor. [Compose](../compose.yaml)
- [x] Share typed connector contracts and validate incoming assessment envelopes. [Connector SDK](../packages/connector-sdk)
- [ ] Extract the modular Fastify API with Zod/OpenAPI contracts and schema migrations for enterprise domains.
- [ ] Provide tenant administration and federation, integration registration, fleet management and collection scheduling.
- [ ] Complete normalization, identity resolution, graph, classification, regulatory, policy, incident, AI, remediation, evidence, reporting and notification domains. Individual pilot capabilities are tracked below.

## 4–6. Onboarding, agents and connectors

- [x] Configure a single installation, provision named operators and source-bound relay credentials, and collect from a configured scope. [Pilot runbook](read-only-pilot.md)
- [ ] Implement tenant onboarding through SSO, applicability, connector discovery, baseline approval, initial assessment and continuous monitoring.
- [x] Collect Linux and Windows privilege evidence with HMAC-authenticated bundles. Buffer outbound PostgreSQL assessments in an encrypted local queue. [Collectors](../collectors) · [Relay](../relay)
- [ ] Deliver enrolled Go relay and endpoint agents, certificate rotation/revocation, signed jobs and updates, proxy support, fleet health, high availability and signed OS packages including macOS.
- [x] Ingest mapped HR CSV/JSON, corroborate exact Entra employee IDs and query PostgreSQL catalog privileges. [Connectors](../connectors)
- [x] Import bounded AWS/GitHub CLI and scanner evidence and check selected personal identifiers in code logging. [Evidence importer](../scripts/evidence.mjs) · [Code check](../scripts/code-scan.mjs)
- [ ] Validate Entra against an authorized live tenant. Extend the SDK with manifests, discovery, checkpoints, coverage, verification and typed action capabilities. Integrate AWS IAM/S3 and GitHub App observations into access reviews.
- [ ] Add delegated cloud connectors, private enterprise adapters and CI checks bound to change approval. Expand endpoint posture signals and enterprise management integrations.

## 7–9. Ingestion, temporal graph and identity resolution

- [x] Validate, deduplicate and transactionally store assessment uploads. Backfill evidence-linked graph edges and reconstruct bounded PostgreSQL grant paths. [Store](../lib/store.mjs) · [Graph migration](../migrations/007-access-graph.sql)
- [x] Preserve unknown results for missing or ambiguous HR mappings, incomplete Entra evidence and stale HR snapshots. [Assessment engine](../relay/offboarding.mjs)
- [ ] Implement general observation envelopes, event outbox, idempotent projection workers and scheduled reconciliation. Introduce JetStream when fan-out requires it.
- [ ] Persist cross-provider canonical identities, review ambiguous links, classify datasets and query temporal graph paths and impact across providers.

## 10–12. Regulatory intelligence, policy and incidents

- [x] Compare scoped database reads with a supplied reviewed policy, current business role, dataset classification and time-bound exception. Report excess, missing, expected and unknown access. [Report engine](../lib/access-report.mjs)
- [ ] Ingest official regulations and company SOPs, version amendments, capture applicability and specialist approval, and publish evidence requirements and reviewed DPDP/internal control mappings.
- [x] Run the versioned personal-data access outcome rule in an optional relay-side OPA service and retain its revision in Operations.
- [ ] Build a policy registry and OPA evaluation with change-triggered and scheduled runs. Persist coverage, errors, stale evidence, exceptions and applicability independently.
- [x] Track collection-health alert episodes, acknowledge them and retry signed webhook delivery. [Alerts](../lib/collection-alerts.mjs)
- [x] Group PostgreSQL excess-access findings into episodes and show the opening and fresh no-grant verification reviews in Operations.
- [x] Let named operators take ownership and record investigation and manual remediation history on a personal-data access incident.
- [x] Bind a direct PostgreSQL SELECT removal proposal to a current finding and require a separate authorized approver.
- [x] Dispatch approved direct PostgreSQL SELECT removals to a source-bound executor, reconcile lost acknowledgments, and link independent verification.
- [x] Schedule an independent post-change review and retry interrupted or inconclusive collections.
- [x] Surface overdue verification and tenant-scoped collector claim history in Operations.
- [x] Notify the operator who queued removal and deduplicate verification alerts until a conclusive review arrives.
- [ ] Correlate access violations into durable incidents with stable fingerprints, ownership, evidence, coverage-aware risk, prioritization and lifecycle history.

## 13–15. AI, remediation and end-to-end workflows

- [x] Test customer-selected compatible model connections and generate bounded assessment summaries. [AI adapter](../lib/ai.mjs)
- [ ] Implement scoped investigation, regulatory retrieval, risk explanation, action planning, evidence review and reporting tools. Test authorization, citations, redaction and model outputs.
- [x] Recollect PostgreSQL privileges after an operator changes access and compare assessment history. Test independent grant paths and transfer-policy drift. [Offboarding tests](../tests/offboarding.test.mjs) · [Access report tests](../tests/access-report.test.mjs)
- [ ] Deliver action catalog, impact preview, exact-target approval, OPA preconditions, Temporal execution, retry/reconciliation and independent closure verification.
- [ ] Validate the full offboarding sequence across HR, identity, cloud, code and database, including a partial failure and a surviving alternate path.

## 16–18. Storage, API and frontend

- [x] Store assessments, observations, graph edges, credentials, alert episodes and deliveries with additive PostgreSQL migrations. [Migrations](../migrations)
- [x] Serve authenticated latest assessments through GET /api/v1/assessments. Restrict latest-per-source selection to the authenticated organization. Preserve the legacy URL and use v1 from the operations UI. [Versioned route](../app/api/v1/assessments/route.js) · [Compatibility and isolation test](../tests/operator-routes.test.mjs)
- [x] Bind named operators and relays to persisted organizations, migrate existing memberships and scope assessment intake, latest reads, history, model counts and collection health. [Organization migration](../migrations/008-organizations.sql)
- [x] Isolate collection alert episodes, recovery evidence, monitor heartbeats, webhook claims and delivery status by organization. [Isolation regression test](../tests/alert-organizations.test.mjs)
- [x] Bind device evidence uploads to enrollment ownership and scope receipt lookup to the authenticated organization. [Isolation test](../tests/device-organizations.test.mjs)
- [x] Enforce row-level security on collected evidence. Test simultaneous organizations, unfiltered reads, rejected foreign writes and pooled connection reuse on PostgreSQL 17. [Database integration test](../tests/integration/evidence-rls.test.mjs)
- [x] Apply row-level security to assessments, results and graph edges. Read both graph views with the caller’s permissions and check concurrent organizations on PostgreSQL. [Integration test](../tests/integration/assessment-rls.test.mjs)
- [x] Enforce row-level security on alert episodes, failed checks, monitor heartbeats and webhook deliveries. Verify concurrent organizations sharing a source and webhook destination. [PostgreSQL integration test](../tests/integration/monitoring-rls.test.mjs)
- [x] Use a one-shot migration job and separate application and worker logins. Verify named dashboard reads, a monitoring sweep, and denial of administrative writes and role switching. [Runtime login integration test](../tests/integration/runtime-logins.test.mjs)
- [ ] Version the remaining APIs. Add tenant/connector administration, agent enrollment/heartbeat, observation batches, graph queries, policies, incidents, approvals, reports and replay endpoints. Add SSE progress and gateway protocols as their consumers ship.
- [x] Provide overview design system, live operations, assessment comparisons, local access report viewer, connection settings and monitoring. [Frontend](../app)
- [x] Drive overview counts from current PostgreSQL checks and show sources with stale or missing collections.
- [ ] Deliver dedicated graph, incident, regulation, policy, remediation, fleet, administration and auditor workspaces with persona-specific authorization.

## 19–21. Evidence, security and deployment

- [x] Record source evidence, collection times and policy versions; export local review and reconciliation results. [Reports](../app/reports) · [Reconciliation](../lib/reconcile.mjs)
- [ ] Deliver signed manifests, protected object retention, key lifecycle, auditor verification and historical replay through approvals, execution and closure.
- [x] Authenticate operators and relays, support credential revocation and gate model use by role. [Authentication](../lib/auth.mjs)
- [ ] Add enterprise IdP, least-privilege tenant roles, separation of duties, scoped secrets, API limits, security audit logs, supply-chain checks and workload identity.
- [x] Package single-installation development deployment in Docker Compose. [Deployment definition](../compose.yaml)
- [x] Run the app image as a non-root user with production dependencies only, a database-backed `/api/health` probe and security headers. Verified by the Compose CI check. [Dockerfile](../Dockerfile) · [Health route](../app/api/health/route.js)
- [ ] Validate managed AWS and self-hosted editions, network boundaries, secrets, backups, restoration, residency and updates. Assess offline distribution for air-gapped customers.

## 22–24. Capacity, observability and repository structure

- [x] Document workload assumptions, size estimates and service objectives; expose source freshness and delivery status. [Design](complyos-2-system-design.md) · [Collection health](../lib/collection-health.mjs)
- [ ] Load-test ingestion and graph queries, measure detection lag and API latency, exercise connector failures and demonstrate recovery objectives.
- [ ] Correlate traces, metrics and logs across intake, policy and verification. Add OpenTelemetry, dashboards and actionable operational alerts.
- [x] Separate relay, connectors, migrations, SDK contracts, application and tests into repository modules.
- [ ] Extract independently deployable API, workers, Go agents and infrastructure packages as implemented. Add release pipelines and connector-contract, browser and tenant-isolation suites.

## 25–27. Delivery, V1 scope and decisions

- [x] Establish the pilot roadmap and architecture decisions. Implement read-only HR/PostgreSQL offboarding, optional Entra corroboration and local access reporting. [Delivery plan](implementation-plan.md)
- [ ] Meet V1 acceptance for all five connectors, enterprise identity-to-data graph, private relay, incident engine, evidence-grounded investigator, approved remediation, reviewed regulatory packs and evidence vault.
- [ ] Complete the authorized read-only enterprise pilot, reconcile findings with the data owner and record measured coverage, security, recovery and performance results.

## Ordered engineering queue

The launch-ordered queue is now in [production-readiness.md](production-readiness.md#launch-checklist). The list below records the original engineering sequence.

1. [x] HR intake, Entra identity corroboration and SOP-based access review.
2. [x] Migrate the operations assessment read to the documented v1 endpoint and verify backward compatibility.
3. [x] Establish persistent organizations and membership for named operators and relays. Backfill existing identities into the installation organization and require server-derived organization context.
4. [x] Apply organization context to the current assessment, graph, history, monitoring, evidence, AI summary and delivery paths. Exercise the existing PostgreSQL isolation and migration tests.
5. [x] Run six pull-request checks, including real PostgreSQL isolation and a Compose restart with retained data. [CI workflow](../.github/workflows/pilot.yml)
6. [x] Restrict named authentication to an exact credential lookup. Test migration of existing grants, scoped relay inventory and immediate revocation using runtime logins.
7. [ ] Require all six check names in GitHub branch rules and qualify upgrades from a previous release before a shared deployment. [Secure pilot plan](implementation-plan.md#secure-pilot-review-and-next-pull-request)
8. [x] Connect the overview to measured assessment results and source freshness.
9. [x] Carry versioned HR, optional Entra and PostgreSQL source observations through assessment intake with explicit time, provenance and coverage.
10. [x] Link HR, optional Entra and PostgreSQL observations within each assessment source. Show supported links and mapping conflicts in Operations.
11. [x] Persist the owner-reviewed personal-data access check and show policy, exceptions and evidence in Operations. See the [delivery plan](implementation-plan.md#identity-linking-and-the-personal-data-access-milestone).
12. [x] Enforce and test aggregate-only model calls for the current connection probe and summary. Richer text, retrieval and investigation tools require separate privacy rules before rollout.
13. [ ] Qualify Saviynt read-only governance evidence and reconcile it with target-system grants.
14. [ ] Deliver enterprise SSO, a reviewed OPA registry, correlated incidents, regulatory ingestion, an evidence vault, Temporal-backed remediation and the Go fleet. Track each release against the [enterprise delivery sequence](implementation-plan.md#enterprise-access-and-privacy-delivery-sequence).

Saviynt progress for item 13: the read-only Analytics adapter and Operations comparison are covered by contract fixtures. Live tenant qualification, stable source snapshots and incremental checkpointing remain open.

SSO progress for item 14: operator APIs validate signed access tokens and resolve reviewer or analyst membership within one configured issuer. Browser SSO qualification and separation of duties for remediation remain open.

Laptop audit progress: read-only Intune managed-device collection and issued-inventory reconciliation are fixture-tested. The Windows collector now reports OS-volume BitLocker protection. Pending qualification covers a licensed Intune tenant, representative Windows laptops and machine-wide signed deployment. [Connection inventory and IT installation](laptop-audit.md)

Policy registry progress: tenant-scoped publication, effective dates, current-definition download and historical SOP comparison are implemented for personal-data reviews. Source-bound relays can poll the control plane for signed SOP and Rego bundles and verify them with an IT-provisioned public key.
