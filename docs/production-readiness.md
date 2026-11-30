# Production readiness review

Reviewed on 30 November 2026 against `main`.

## Summary

ComplyOS is **ready for a controlled pilot** with one design-partner customer on a single PostgreSQL source. It is **not yet ready for general availability**. The core engine (read-only collection, policy evaluation, two-person remediation, independent verification) is well built and tested. Most of the remaining work is in operations, multi-tenant hosting and connector coverage.

| Area | Status | Notes |
| --- | --- | --- |
| Core audit engine | Ready for pilot | Read-only relay, OPA rule, policy registry, evidence receipts. 41 unit tests plus integration tests. |
| Remediation | Ready for pilot | Two-person approval, scoped PostgreSQL grant removal, durable receipts, independent verification. |
| Security model | Good | Row-level security per organization, separate app/worker DB roles, OIDC for operators, signed policy bundles, origin checks. `npm audit`: 0 vulnerabilities. |
| Demo | Ready | Guided six-step demo with presenter script ([demo-script.md](demo-script.md)). |
| Connectors | Partial | PostgreSQL, HR CSV, Entra, Intune are working. Saviynt is fixture-tested only. Microsoft 365, AWS IAM and GitHub remediation, Okta, Jamf, CrowdStrike are planned. |
| AI planner | Partial | The audit plan uses keyword rules. The model only orders checks. A real LLM policy-to-checklist step is roadmap work. |
| Hosting | Not ready | Docker Compose on one host. No managed deployment, backups, high availability or upgrade procedure. |
| Observability | Not ready | No structured logs, metrics, tracing or error reporting. |
| Customer onboarding | Not ready | Organizations, relay tokens and memberships are created from the command line. |
| Compliance of ComplyOS itself | Not started | No SOC 2, pen test, DPA or data-retention policy. Customers in finance will ask for these first. |

## Launch plan

### Phase 1 · Pilot launch (2–4 weeks)

1. **Production image.** Use a multi-stage Dockerfile that runs `npm ci --omit=dev`, copies only the build output and runs as a non-root user. Add a health-check endpoint (`/api/health`) and container `HEALTHCHECK`.
2. **CI gate on every pull request.** Run `npm test`, `npm run build` and the compose smoke test (`scripts/ci-compose.sh`) on pushes to `main`. Protect `main` and require the checks to pass.
3. **Secrets.** Load `.env` values from a secrets manager (AWS Secrets Manager, Vault). Document key rotation for `RELAY_TOKEN`, operator passwords and device keys.
4. **Backups.** Nightly encrypted PostgreSQL backups with a tested restore. Evidence is the product, so losing it is the worst failure.
5. **TLS and sign-in.** Terminate HTTPS at a reverse proxy. Make `AUTH_MODE=oidc` the default for any installation outside a laptop. Keep shared-password mode for local evaluation only.
6. **Logging and alerts.** JSON logs with request IDs, error reporting (e.g. Sentry), and an uptime check. Alert on failed collections and on verifications that are overdue.
7. **Runbook.** One page: install, upgrade, back up, restore, rotate secrets, who to call.

### Phase 2 · Paid launch (1–3 months)

1. **Managed cloud offering.** Hosted control plane per customer (or strict multi-tenant with the existing row-level security), with the relay staying inside the customer’s network.
2. **Self-service onboarding.** In-app screens to create an organization, invite operators, issue relay tokens and connect sources, instead of CLI commands.
3. **Real AI planning.** Use an LLM to turn uploaded SOPs and regulations into a checklist with citations, behind the existing human approval step. Keep the rule-based planner as the fallback.
4. **Connector coverage for the demo story.** Microsoft 365 sharing, AWS IAM and GitHub read connectors, so the demo’s systems all exist in the product. Qualify Saviynt on a live tenant.
5. **Report export.** Server-generated PDF with a signed hash of the evidence, so auditors can trust it was not edited.
6. **Rate limiting and abuse protection** on public API routes (relay upload, device upload, AI).

### Phase 3 · Enterprise readiness (3–6 months)

1. SOC 2 Type I, external penetration test, DPA and data-retention settings.
2. SSO/SCIM provisioning, audit log export to SIEM (Splunk, Sentinel).
3. High availability, documented RPO/RTO, zero-downtime migrations.
4. Mapping of checks to frameworks (SOC 2, ISO 27001, PCI DSS, RBI/SEBI where relevant).

## Biggest risks

- **The demo shows more than the product does today.** Microsoft 365, AWS and GitHub are simulated. Say so when asked, and prioritise those connectors (Phase 2, item 4).
- **Single-host deployment.** One disk failure loses evidence until backups are in place (Phase 1, item 4).
- **Security tools get security reviews.** Expect customer security questionnaires early. Start the SOC 2 readiness work in parallel with the pilot.
