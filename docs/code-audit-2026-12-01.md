# Code audit, 1 December 2026

This audit is based on reading the source code on `main` (commit `1bdf31c` plus the `.env.example` change), not the documentation. It covers:
- authentication and every API route's access check;
- database access and row-level security;
- the remediation workflow and executors;
- the relays and the Go relay;
- signing and the evidence vault;
- the Next.js configuration.

The guided demo was run end to end in Docker with a headless browser.

**Summary.** The core is sound:
- Every API route checks who is calling.
- There is no SQL built from user input.
- All data access goes through organization-scoped transactions with row-level security.
- Sessions, SCIM tokens and relay secrets are random and stored only as hashes.
- SAML uses a maintained library with replay protection.
- There is no HTML injection: no `dangerouslySetInnerHTML` anywhere.

The real problems are in **trust boundaries the code does not enforce yet**:
- verification is not independent of the executor;
- one administrator can satisfy two-person approval alone;
- Go relay updates have no platform or rollback protection;
- there is no signing-key rotation.

None of these block a demo. Items 1 to 4 should be fixed before a paying customer relies on the product.

## Status after the fixes of 1 December 2026

Fixed, with tests: **2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 20, 21, 23, 24, 26.** Number 19 was fixed earlier.

**8** was fixed on 1 December 2026 (B2):
- service-specific credentials, SSH keys and signing certificates are deactivated;
- a deny-all inline policy closes role assumption and every other path;
- the re-check covers the same paths.

Earlier role sessions expiring on their own, and Identity Center users that cannot be disabled through the API, are documented limits.

Still open:
- **22:** unauthenticated backup encryption.
- **25:** rate-limit buckets.

**Correction to finding 1.** It was overstated. Executor credentials are refused on every evidence upload (`isGrantExecutor` gives 403). The shared `RELAY_TOKEN` works only in shared-password mode, where removals cannot be proposed or approved at all. Reports from a relay that is not bound to a source no longer decide removals anyway.

How each fix works:
- **2:** the admin role and approval rights need a second administrator (`privilege_requests`, migration 042). The first approver can be named server-side with `scripts/identity.mjs set-approver`.
- **3:** Go relay updates sign version, OS/architecture, hash and URL together. Relays refuse older versions and swap the binary safely, including on Windows.
- **4:** key ring of every signing key used, kept as public keys on disk.
- **5:** reports dated more than 5 minutes in the future are refused.
- **6:** the monitor serves every organization by default.
- **7:** one removal per retained account.
- **9, 10:** laptop revocation in Settings, and laptop names per organization.
- **11:** analyst or admin role for plans, reports and seals; admin for vault export.
- **12:** Content-Security-Policy.
- **13:** `idpIssuer` required; sign-in started at the identity provider needs `allowIdpInitiated`.
- **14:** the in-app approver right also covers policy approval.
- **15:** bounded SCIM body.
- **16, 17:** cross-site check on every change.
- **18:** same-site logout.
- **20:** atomic laptop enrollment.
- **21:** newest "last seen".
- **23:** OIDC config cached until the file changes.
- **24:** errors no longer hidden.
- **26:** sign-in checked before the body is read.

## High

| # | Finding | Where | Why it matters | Fix |
| --- | --- | --- | --- | --- |
| 1 | **Verification is not independent of the executor.** Any relay bound to a source can upload the leaver or sharing report that marks an executed removal *verified*. That includes the executor's own credential, and the shared `RELAY_TOKEN`, which may upload for any source. | `app/api/v1/leaver-access/route.js:28`, `app/api/v1/sharing-reviews/route.js:27`, `lib/access-removals.mjs` `verifyRemovals` / `verifySharingFixes` | "Independently verified" can be produced by the same credential that did the removal. That is the main claim auditors rely on. | Refuse verification from executor identities, and from the identity named in the receipt. Require a source-bound reader relay for verification. Never let the shared token verify. |
| 2 | **One administrator can satisfy two-person approval alone.** An admin can invite a second operator (and receives its password), or give themselves `can_approve`, then propose with one account and approve with the other. | `lib/admin.mjs` `inviteOperator`, `updateOperator` | Two-person control is the product's core safeguard. Today it is enforced on names, not on people. | Granting approval rights should need a second admin, or come only from the identity provider or `REMEDIATION_APPROVERS`. An approver should not approve removals proposed by an account they created. Alert on approver changes. |
| 3 | **Go relay self-update has no platform and no rollback protection.** One manifest is served to every relay; it carries no OS or architecture. Any older signed manifest is accepted. On Windows, a running executable cannot be renamed over. | `agent/update.go:25-78`, `app/api/v1/relay/update/route.js` | A mixed Linux/Windows/macOS fleet would install the wrong binary. An attacker who replays an old manifest downgrades relays to a vulnerable version. | Put `goos`/`goarch` and a monotonic version in the signed message, refuse versions not newer than the running one, and serve one manifest per platform. On Windows, stage the file and swap it at restart. |
| 4 | **The signing key cannot be rotated.** Reports and vault checkpoints are verified only with the current key. | `app/api/v1/reports/verify/route.js:22`, `lib/evidence-vault.mjs` `verifyVault` | After a key change, every earlier report shows as invalid and the vault reports *checkpoint signature invalid*, which looks like tampering. | Keep a key ring (current plus retired public keys, by `key_id`). Verify each signature with the key it names. |

## Medium

| # | Finding | Where | Fix |
| --- | --- | --- | --- |
| 5 | Reports dated in the future are accepted. A leaver, sharing or classification report with `observedAt` next year stays the "latest" until then, hides newer real reports and keeps freshness green. | `app/api/v1/leaver-access/route.js`, `sharing-reviews`, `classifications`, `lib/leaver-access-contract.mjs` | Refuse `observedAt` more than a few minutes in the future (access reviews already flag `FUTURE_COLLECTION`). |
| 6 | The collection monitor serves one organization. Other organizations on the same installation get no collection alerts, overdue-verification alerts, retention or SIEM/ticket delivery. | `scripts/collection-monitor.mjs:7` | Loop over all organizations, or run one monitor per organization and document it. |
| 7 | A removal covers only the first account. If a leaver has several retained accounts in one source (for example an IAM user and an Identity Center user), only `rows[0]` is proposed. The others stay open with no message. | `lib/access-removals.mjs` `proposeRemoval` | Propose one removal per retained account, or require the account in the request. |
| 8 | AWS removal leaves other paths open: the IAM user's groups and policies, MFA devices, signing certificates, SSH keys and service-specific credentials; roles reachable from other principals; and the Identity Center user, which stays enabled. | `connectors/remove-access.mjs` `aws()` | Say exactly what is removed (the UI label is close). Optionally disable the Identity Center user and delete service-specific credentials. The independent re-check must look at the same paths. |
| 9 | Laptops cannot be revoked. Nothing sets `device_keys.revoked_at`, and the legacy `DEVICE_KEYS_FILE` fallback would accept a revoked device anyway. | `app/api/device/route.js:25-31`, `lib/admin.mjs` | Add a revoke action in Settings. Use the key file only when the database has no row at all, and drop it after `import-device-keys`. |
| 10 | Device names are global across organizations, because the primary key is `device`. One customer enrolling `LAPTOP-1` blocks that name for every other customer and reveals that it exists. | `migrations/039-operations.sql` | Make the key `(organization_id, device)` and include the organization in the upload. |
| 11 | Roles are coarse. Any operator, including a reviewer, can approve an audit plan, issue a signed report, seal the vault and export the full vault, which holds every record's text. | `app/api/v1/audit` (`approve_plan`), `app/api/v1/evidence-vault` (`?export=1`), `app/api/v1/reports/audit` | Require analyst or admin for plan approval and reports, and admin (or an auditor role) for vault export. |
| 12 | There is no Content-Security-Policy header. The other security headers are set. | `next.config.mjs` | Add a CSP: `default-src 'self'` with nonces for Next.js scripts. |
| 13 | SAML leaves `idpIssuer` optional and accepts unsolicited (IdP-initiated) responses. | `lib/saml.mjs` | Require `idpIssuer`. Make IdP-initiated sign-in an explicit opt-in setting. |
| 14 | Policy approval rights come only from the `POLICY_APPROVERS` environment variable. The in-app approver flag works for removals but not for policies. | `app/api/v1/policy-registry/route.js:9` | Use the same rule as removals. |

## Low

| # | Finding | Where |
| --- | --- | --- |
| 15 | SCIM reads the whole request body before checking its size (`req.text()`). | `app/scim/v2/Users/route.js`, `[id]/route.js` |
| 16 | An `Origin: null` header makes `new URL(origin)` throw, so the CSRF check returns 500 instead of 403. | `lib/auth.mjs` `requireOperator` |
| 17 | With Basic sign-in (browsers cache it), two POSTs skip the JSON content-type check: issue report and seal vault. A cross-site form can trigger them. The impact is low (an extra report or seal). | `app/api/v1/reports/audit/route.js`, `app/api/v1/evidence-vault/route.js` |
| 18 | SAML logout has no origin check (logout CSRF). | `app/api/saml/logout/route.js` |
| 19 | In mock-demo mode the redirect uses the `Host` header, which allows an open redirect. Only applies with `COMPLYOS_MOCK_DEMO=1`. | `proxy.js` |
| 20 | Laptop enrollment writes the key and its audit event in two separate transactions. | `lib/admin.mjs` `enrollLaptop` |
| 21 | Settings' "last seen" per source takes whichever table was read last, not the newest time. | `lib/admin.mjs` `connectionStatus` |
| 22 | ~~Backups use AES-256-CBC without authentication. Integrity relies on the checksum list inside the archive.~~ Fixed: authenticated AES-256-GCM stream (`scripts/backup-crypt.mjs`). | `scripts/backup.sh` |
| 23 | The OIDC config file is read from disk on every request. | `lib/oidc.mjs` |
| 24 | The audit status hides a failing device-key query (`.catch(() => [])`). | `lib/audit-workflow.mjs` |
| 25 | When no `X-Forwarded-For` header is present, all clients share the rate-limit bucket `direct`. Limits are also per replica. | `lib/rate-limit.mjs` |
| 26 | The audit-planning route reads and parses the request body before checking who is calling. | `app/api/v1/audit-plans/route.js:14-31` |

## Gaps (missing, not wrong)

- **No browser tests of the real app.** Only APIs, the database and the demo are exercised. A Playwright run over Audit, Operations, Leavers, Reports and Settings would catch broken pages.
- **Connectors are not qualified on real tenants.** Entra, Intune, AWS, GitHub, Microsoft 365 and Saviynt are tested only against simulated APIs. PostgreSQL is the only one tested live.
- **Intune is not part of the audit.** `relay/laptop-audit.mjs` compares Intune with an inventory, but its result does not feed the audit. The audit uses ComplyOS's own collectors.
- No load tests, no distributed tracing, no penetration test.
- Not built: Workday, Darwinbox, Okta, on-premises AD, MySQL, SQL Server, Snowflake, Jamf, CrowdStrike.

## Demo check

`./setup.sh demo` was run in Docker, and every screen was walked with a headless browser:
1. load the policies;
2. AI plan;
3. approve;
4. run the audit;
5. findings;
6. request, approve, remove, retry and re-check;
7. report, print and download JSON;
8. start again.

**All steps work, with no page errors, no console errors and no failed requests.** The old app links (`/operations`, `/audit`, `/leavers`, `/reports`, `/admin`) redirect to the right demo step.

Where the demo and the product disagree:

1. **AWS "PayrollReader role" is shown as removed.** The real AWS action cannot remove a role. It deactivates keys, removes the console password and removes Identity Center assignments and groups. The demo should say "Identity Center permission set PayrollReader".
2. **Laptop evidence is shown as Microsoft Intune.** The real audit uses the ComplyOS Windows, macOS and Linux collectors. Intune is a separate script that does not feed the audit.
3. **The public-file and laptop findings stop at "assigned to the owner".** The product now has a two-person "remove public link" action and ServiceNow or Jira tickets. Showing the ticket and the link removal would match the product.
4. **The demo report is plain.** The product's report is Ed25519-signed, states the evidence-vault head hash, and includes SOC 2, ISO 27001, PCI DSS and DPDP coverage. None of this appears in the demo. It also does not show the data map (database classification) or the laptop content scan.

Recommendation for the expo: the demo is ready as it is. Fixing point 1 removes a claim the product can't back up. Points 3 and 4 would show features that already exist.
