# ComplyOS 2.0 implementation plan

[Architecture implementation checklist](architecture-checklist.md)

> **Current status and next steps (30 November 2026).** What is built today, per connection and agent, is in [status.md](status.md). The ordered launch plan (pilot, paid launch, enterprise) is in [production-readiness.md](production-readiness.md) and replaces the "next" notes at the end of this document. The phases below remain the long-term engineering design. The sections after "Next build sequence" are a dated progress log.

The [system design](complyos-2-system-design.md) defines the target. Weeks are overlapping estimates from kickoff. The [architecture and module inventory](architecture.md) records the implemented baseline and the [pilot runbook](read-only-pilot.md) describes the workflow available today.

## Delivery phases

| Phase | Starting point and work | Acceptance evidence |
|---|---|---|
| 1 · Core platform · weeks 1–4 | Preserve existing Next.js clients, versioned assessment intake and PostgreSQL migrations. Introduce Fastify with shared TypeScript/Zod contracts, OpenAPI, OIDC and tenant-scoped storage. | A legacy relay upload, retry and historical read survive migration. Two tenants with identical external IDs cannot read each other's records, queued work or exports. |
| 2 · Enterprise graph · weeks 4–7 | Extend the HR-to-PostgreSQL snapshot projection with validity intervals, cross-source identity resolution, data classification and bounded traversal. | Reconstruct two independent paths at a specified time. Trace each hop to a source observation. Route ambiguous identities to review and retain unknown coverage. |
| 3 · Collection infrastructure · weeks 6–12 | Extend read-only collection to HR, Entra, PostgreSQL, AWS IAM/S3 and GitHub. Port the relay to Go with certificate enrollment, revocation and encrypted buffering. | Exercise pagination, partial permissions and stale evidence per connector. Restart a disconnected relay and replay its queue without duplicate observations. Record live sandbox validation separately from fixture coverage. |
| 4 · Compliance detection · weeks 10–13 | Evaluate reviewed policies on graph changes and scheduled reconciliation. Add applicability, expiring exceptions, incident fingerprints and coverage reporting. | Repeated observations update one incident. An expired exception triggers evaluation. An unavailable required source yields an explicit coverage gap. |
| 5 · Safe remediation · weeks 13–17 | Persist typed plans and exact parameters, check policy and approval expiry, execute with scoped credentials and reconcile uncertain outcomes using Temporal. | Interrupt a workflow after an external change. Recover the receipt or reconcile state before retry. Keep an incident open when fresh collection finds another access path. |
| 6 · Evidence and intelligence · weeks 15–21 | Store signed manifests and retained evidence objects. Version government sources and company SOPs. Add specialist review, retrieval, scoped AI tools and auditor reports. | Replay a historical decision using the original observations, policy, approvals and verification. Validate signatures. An investigation cites authorized evidence through the tenant's selected provider. |
| 7 · Enterprise pilot · weeks 21–24 | Run isolation, load, recovery and failure-injection tests. Deploy read-only in an authorized environment and reconcile findings with the data owner. | Record observed latency, freshness, missing sources and restore results against the objectives in design section 22. Obtain owner review of retained access, unexplained grants and unresolved identities. |

## Next build sequence

1. **HR intake implemented.** CSV exports use configurable columns and the existing JSON assessment contract. Automated tests cover equivalent assessments, duplicate IDs, missing mappings and shared roles.
2. **Directory correlation implemented for the offboarding relay.** The optional read-only Entra adapter records exact employee-ID match evidence and collection time. Tests cover pagination, duplicates, missing identities and partial visibility. Authorized live-tenant validation remains open.
3. **Access report implemented for PostgreSQL.** The local relay report compares scoped read privileges with reviewed business-role expectations and time-bound exceptions. The Reports page displays observations, policy references and grant evidence. Production policy approval, centralized report history and additional data sources remain open.
4. **Platform foundation.** The operations workspace now reads its authenticated organization through the [versioned assessments API](assessment-api.openapi.yaml). Named operator and relay credentials carry persistent organization membership. Assessment intake, latest reads, history, AI counts and collection health use this context. Collection alerts, sweep heartbeats and webhook deliveries are scoped by organization. Device evidence intake and receipt lookup use enrollment and operator organization membership. PostgreSQL enforces row-level security on collected evidence, assessment snapshots, results, graph projections, alert episodes, failed checks, heartbeats and webhook deliveries. Compose provisions separate non-administrative application and worker logins before service startup. The overview shows current offboarding outcomes and sources needing review. Run the phase 1 compatibility and isolation checks.

Use HR, Entra and PostgreSQL offboarding as the first end-to-end acceptance case. Extend the same graph to role transfers and excessive sensitive-data access. Introduce approved writes in a controlled environment after the workflow recovery and verification gates pass. The enterprise pilot starts in read-only mode.

## Secure pilot review and next pull request

The November 26 review starts at `90ab52c` and includes an update for `e27fc50`. At `2a0c5d0`, the HR-to-PostgreSQL offboarding check remains the working pilot. Its negative finding covers the selected database privileges. A live customer deployment, organization-wide access discovery and automated remediation remain open milestones.

| Review finding | Evidence at the reviewed branch head | Remaining work |
|---|---|---|
| Database isolation and permissions | Migrations 011–013 cover evidence, assessments, results, graph projections, alerts, heartbeats and deliveries. A one-shot migration job provisions separate app and worker logins. Migration 014 gives the dashboard read-only collection health. | Review the pre-authentication identity lookup and direct grants on the identity registry. Prove the full Compose startup and upgrade on a clean runner. |
| Graph maintenance | A retained assessment inserted through the scoped assessment role triggers graph projection. The integration test reads the resulting edges and paths under two concurrent organizations. | Preserve the insert-only projection. Define separate permissions and tests if a future maintenance job needs to rewrite edges. |
| Identity, coverage and product scope | The relay uses reviewed HR-to-database mappings, optional exact Entra matches and a PostgreSQL-specific graph. AI summarizes counts. The administrator changes access and the relay checks again. | Add mapping provenance and review, a machine-readable coverage statement, provider-neutral observation contracts and authorized live Entra validation. Personal-data incidents now cover scoped PostgreSQL read grants. Cross-provider incident correlation, sourced regulatory controls, enterprise SSO and durable remediation remain planned. |
| Repeatable verification | The repository has a Node regression suite and four integration test files for real PostgreSQL. The default test command excludes the integration directory. No GitHub Actions workflow is tracked at this revision. | Publish a repeatable result on every pull request before expanding the overview or graph. |

### Next item — continuous integration for the secure pilot

1. Add a GitHub Actions workflow for pull requests targeting `main` and pushes to that branch. Use Node 24, the committed lockfile, read-only repository permissions and disposable credentials.
2. Run `npm ci`, `npm test` and `npm run build`. In a separate job start fresh PostgreSQL 17, wait for readiness, set `COMPLYOS_TEST_DATABASE_URL` and run `node --test --test-concurrency=1 tests/integration/*.test.mjs`. These tests provision cluster roles and must have their own disposable database.
3. Exercise the documented Compose startup on a runner with sufficient disk. Require a successful migration exit, an authenticated assessment read and a completed worker sweep. Restart with the same volume and verify an existing assessment remains readable. Add dependency auditing and secret scanning as distinct checks with a documented failure policy.
4. Verify the workflow on a pull request. Demonstrate that a deliberately failing isolation assertion makes the integration check fail, then restore it and record the passing run. Configure the agreed checks as required for merging where repository administration access permits.

**Acceptance evidence.** A reviewer can open the PR checks and identify the build, regression, PostgreSQL isolation, Compose startup and security results separately. Missing integration configuration or a failed migration fails its job. A green workflow is the prerequisite for the next security change. Migration 015 restricts identity lookup and relay inventory. The measured overview uses organization-scoped collection health. The relay now attaches versioned HR, Entra and PostgreSQL observations with provenance and coverage. Next, link observations to stable identities and retain mapping provenance for review.

The [Secure pilot workflow](../.github/workflows/pilot.yml) defines six PR checks. Dependency auditing fails on high or critical advisories in the lockfile. Secret scanning fails on detected secrets in introduced commits and redacts matched values. A runner or scanner error also fails its job. The [Compose check](../scripts/ci-compose.sh) uses disposable credentials and retains its test volume across service recreation.

### Identity linking and the personal-data access milestone

Operations now groups the latest assessment by employee within its organization and relay source. Each supported HR, directory or database identity link shows its source and observation time. The same employee ID keeps its key across runs in that scope. Shared accounts, conflicting records and missing evidence require review. The assessment retains the underlying observations.

A source-authorized relay can now submit the owner-reviewed personal-data report for its organization. Operations shows classification, policy version, expected business-role access, observed PostgreSQL grants, exception expiry and source evidence. Reviewers can compare a fresh assessment with an earlier assessment for the same source and policy. Reviewed regulatory mappings follow this control. Each mapping needs a source clause, version and reviewer before it can support a regulatory assessment.

## Enterprise access and privacy delivery sequence

The first release should answer one question end to end. When an employee transfers out of Lending, does an old approval or group still give them read access to restricted KYC data? Keep the read-only pilot usable at every milestone. These are proposed deliverables. Live connector qualification depends on customer-authorized credentials, representative test accounts and access to the relevant product APIs.

### Which source answers which question?

| Question | First source | Expansion |
|---|---|---|
| Who is the employee, and what business role do they hold now? | Current HR export and exact Entra employee-ID match | Darwinbox or Workday for dated employment changes |
| What should the employee be able to read? | Data owner's versioned classification, role policy and exceptions | Data catalog for resource labels and ownership |
| What access was requested, approved or certified? | Planned read-only Saviynt connector for accounts, entitlements, assignments and available approval, expiry and certification evidence | SailPoint for governance records, Jira or ServiceNow for supporting approvals |
| What access can the account exercise? | PostgreSQL catalog grants and role paths | Entra and Okta group assignments, AWS IAM and S3 policies, GitHub organization, team and repository permissions |

Preserve discrepancies. An approved Saviynt request explains how access was authorized at a point in time. An expired approval, a current business-role mismatch and a PostgreSQL grant can all coexist. Retain source identifiers, timestamps, coverage and tenant scope on each fact. A missing page, ambiguous account or inaccessible target leaves the relevant question open.

### Milestones and release checks

| Order | Deliverable | Demonstration required to close the item |
|---|---|---|
| 1 | **Personal-data access review in Operations.** Persist the existing local report under the authenticated organization with resource classification, role expectation, policy version, exception window and observed grant. | Run the transfer example with an excess grant, a valid exception and a stale HR feed. Show three distinct outcomes and retain both assessments after correction. |
| 2 | **Privacy boundary for every model connection.** Route model calls through one server-side outbound policy, including customer-hosted models and future retrieval, embeddings and tools. Keep aggregate summaries as the default. | Capture requests at a test provider for every supported operation. Verify the privacy rules below before enabling richer prompts. |
| 3 | **Read-only Saviynt and access connectors.** Map tenant-specific API fields with the customer. Start with contract fixtures and paginated incremental reads. Record checkpoints, source record IDs, revocations, timestamps and partial coverage. Add other providers in the order required by the pilot. | Reconcile an HR transfer, a historical Saviynt approval and a live PostgreSQL grant. Repeat a collection without duplicating facts. Demonstrate an expired credential and an interrupted page sequence. Record authorized sandbox results separately from fixture tests. |
| 4 | **Enterprise SSO and separation of duties.** Introduce OIDC first, with SAML federation through an enterprise identity broker where needed. Bind issuer and subject to tenant membership and approved reviewer, approver, operator and auditor roles. | Two organizations can use overlapping employee IDs safely. Revoked membership blocks access. A plan author cannot approve their own execution. |
| 5 | **Versioned OPA policy service.** Translate the reviewed access rule into tested Rego, publish reviewed bundles with effective dates, and pin the policy version and inputs to every evaluation. | Compare the existing JSON evaluator and OPA on the same fixtures. Reproduce an old decision after a policy update. A missing policy or required fact yields an explicit incomplete assessment. |
| 6 | **Correlated access incidents.** Group repeated findings by tenant, control, identity and resource. Track each independent grant path and each source's coverage. | Two grants to one KYC table open one incident with two paths. Removing one leaves it open. A failed collector leaves verification pending. Fresh evidence for all scoped paths permits closure. |
| 7 | **Evidence vault and regulatory intelligence.** Deliver signed evidence manifests, protected signing keys, tenant-specific retention and auditor-scoped replay. In parallel ingest one official regulatory source, version amendments and route proposed clause-to-control mappings and applicability through specialist review. | An auditor can verify an export, detect altered evidence and reconstruct a past decision. A published obligation links to its source, effective version, applicability decision, reviewer and technical evidence. An amendment queues the mapping for review. |
| 8 | **Temporal and approved remediation.** First run a durable preview and approval workflow without writes. Then add one typed, tightly scoped PostgreSQL revocation. Bind approval to target, parameters, policy, evidence fingerprint and expiry. Recheck before execution and verify through a separate read-only credential. | Restart the worker after a successful external change and before receipt storage. Reconcile before retry, record partial execution and keep the incident open if another grant remains. A stale approval requires a new review. |
| 9 | **Go relay and endpoint fleet.** Qualify an outbound-only Go relay before expanding endpoint coverage. Add certificate enrollment, rotation and revocation, encrypted offline buffering, signed jobs and signed updates. Roll out privileged-group collection on Linux and Windows, then qualify macOS. | Disconnect and reconnect the relay without losing or duplicating observations. Revoke a device certificate, reject an unsigned update and show stale devices in fleet health. Verify installer, upgrade and uninstall on each supported OS. |

### Personal data before any LLM call

The authenticated summary route reads three counts, the collection time and freshness. At the outbound boundary, the model client accepts only the approved aggregate shape, omits the timestamp and bands each count. The connection test sends a fixed prompt. Both operations use server-approved models and provider destinations. The following requirements also govern any future expansion to text or tools.

- Build outbound payloads from a typed allowlist for each operation. Omit names, emails, employee and account IDs, customer rows, Aadhaar and PAN values, raw evidence and credentials from model content. Keep provider authentication secrets confined to the transport credential. Allow tenants to disable inference or restrict destinations.
- Where an approved investigation needs to follow the same subject across evidence, issue an opaque case- and tenant-scoped alias. Keep the mapping inside the tenant boundary. Treat pseudonymized evidence as sensitive. Apply separate rules for small counts or unusually identifying combinations.
- Screen approved text locally before transmission. Block unrecognized fields, unsafe free text, masking failures and unapproved destinations. Apply the same rules to retrieved passages, tool outputs, retries, tracing and logs. Record the policy version and decision without storing the raw prompt.
- Seed synthetic identifiers and secrets into nested fields and retrieved text. Inspect outbound model bodies, logs and traces. Assert that forbidden values never appear, aliases cannot correlate tenants, and a rejected payload produces zero provider calls. Run these tests for external and private endpoints.

**Milestone 1 delivered:** Operations retains submitted personal-data access reviews and compares two assessments for the same source and policy. The connection probe and assessment summary now enforce a versioned outbound privacy policy. The next implementation item is the read-only Saviynt connector and reconciliation against target-system grants. Milestone 2 gates every expansion of AI input. Milestones 4 and 7 can begin alongside read-only connector work. Shared enterprise rollout requires tenant SSO and isolation tests. Production writes additionally require approved policy, incident tracking, retained evidence and durable recovery.

Milestone 3 now includes a fixture-tested Saviynt Analytics reader. The next qualification step is to compare its paginated output with an authorized tenant's control export, verify the account-to-resource mappings and source refresh time, and establish whether the tenant supports a consistent snapshot or change cursor. See the [operator guide](operator-guide.md#compare-saviynt-approvals-with-observed-access).

Milestone 4 now includes signed access-token validation at the operator API boundary and per-request membership checks. Browser login and logout through the customer's gateway, provider qualification, SAML federation and distinct approval/execution roles remain open. [Operator API setup](operator-guide.md#use-an-enterprise-identity-provider-for-operator-apis)

The overview now links to configured gateway sign-in and sign-out routes. The browser qualification script checks organization membership, dashboard access with a renewed token and loss of access on logout. Run it against the pilot identity provider to record deployment-specific results. [Gateway qualification procedure](operator-guide.md#qualify-gateway-login-refresh-and-logout)

Milestone 5 now supports opt-in OPA evaluation of the personal-data access outcome. The relay checks revision and parity, and Operations retains the evaluator identity. Next are a reviewed policy registry, immutable bundle distribution, effective dates and historical rule replay. [OPA setup](operator-guide.md#evaluate-an-access-review-with-open-policy-agent)

The personal-data SOP registry now accepts immutable, effective-dated approvals from explicitly authorized operators. Reviewers can download the active definition and replay stored evidence in Operations with pinned v1 logic. Automatic relay distribution of signed OPA bundles and change-triggered incident evaluation remain open.

Source-bound relays can now pull signed OPA bundles containing the approved SOP and v1 Rego evaluator. The next milestone is to correlate repeated excess-access observations into one incident and track independent verification across subsequent reviews.

Operations now groups retained PostgreSQL personal-data findings into access incidents and links opening and verification receipts. The next step is assigning an incident owner and recording investigation and manual remediation activity against that history.

Access incidents now support self-assignment, investigation notes and manual remediation history attributed to named operators. Next, introduce a scoped remediation proposal tied to the affected grant and evidence revision for independent review before execution.

PostgreSQL direct SELECT removal proposals now support immutable, evidence-bound targets and independent approval or rejection. The next step is a durable execution queue with a fresh preflight check, idempotent dispatch, reconciliation and independent post-change verification.

The PostgreSQL pilot now supports explicitly queued direct SELECT revocations, short-lived relay leases, a target-side transactional receipt and an independent post-change access review. Next, schedule the read-only verification collection automatically when the execution receipt arrives.

Successful execution receipts now schedule an independent read-only review, including receipts awaiting verification at upgrade. A source-bound collector polls, retries interrupted work and uploads the supporting evidence. Next, expose overdue verification requests and their retry history in Operations.

Operations now flags unresolved verification requests 15 minutes after execution and shows the latest collector claims and retry reasons. Next, notify the responsible operator when verification becomes overdue and deduplicate notifications until the condition clears.

The monitor now routes overdue verification alerts to the operator who queued execution, with signed opening and resolution events for configured webhook receivers. Next, support explicit handoff of verification responsibility when that operator is unavailable.
