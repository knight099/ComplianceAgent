# ComplyOS UX improvement plan

The first screen should help a compliance lead answer three questions in a few seconds. What needs attention? Who handles it? What is the next decision?

This review draws on public product screenshots, vendor help pages and published demo material. It covers documented workflows and visible interface patterns. We will validate the proposed ComplyOS flow with first-time operators.

## Competitor patterns

| Product | Observed dashboard and workflow | ComplyOS design decision |
| --- | --- | --- |
| Vanta | My Work prioritizes assigned work, separates items waiting on others and opens the relevant task. Tests surface urgent failures and remediation guidance. | Start with a short work queue. Give each item an owner or an explicit Unassigned state, one next action and a reason it needs attention. [My Work](https://help.vanta.com/en/articles/11997605-my-work-page) · [Tests](https://help.vanta.com/en/articles/11345374-the-tests-page) |
| Drata | Dashboard cards link to scoped control or test views. Test details explain failures and connect them to controls and evidence. | Let a summary count open the corresponding filtered work. Give each issue the latest check time, affected scope and evidence behind its status. [Dashboard](https://help.drata.com/en/articles/13259515-dashboard-overview) · [Test details](https://help.drata.com/en/articles/13392374-view-and-manage-test-details-new-experience) |
| Sprinto | Control Health groups results into setup, work needed and readiness. Its Monitoring table gives operators filters and check-level actions. | Give missing evidence its own visible state and route it to the person who can refresh the source. Show a small set of actionable checks with an understandable scope. [Control Health](https://docs.sprinto.com/dashboard/control-health-dashboard) · [Monitoring table](https://docs.sprinto.com/monitoring/dashboard-actions/working-with-the-monitoring-table) |
| Veza | Access Intelligence leads with risks and their severity. Access Reviews show how access is granted, prior decisions and scoped remediation. The published features also describe verification of revoked access. | Open a focused case with human-readable access paths, then offer a graph for deeper investigation. Put the approval, execution and independent verification in one timeline. [Dashboard example](https://cdn.veza.com/content/uploads/Access-Intelligence.pdf) · [Access Reviews](https://veza.com/wp-content/uploads/2025/04/Access-Reviews-Veza-Mar-2025.pdf) |

## Status (30 November 2026)

The guided demo now implements the P0 and P1 items below as a six-step story (policies, plan, audit, findings, fix and verify, report). One change from this plan: the demo **starts at step 1 instead of a pre-seeded audit**, so presenters tell the story in order. The remaining work is applying the same flow to the live workspace with real APIs ([item 2.9](production-readiness.md#stage-2--paid-launch-target-23-months)) and running the five-user usability test below. The sections that follow are the original review.

## Current ComplyOS experience (before the guided demo)

The mock workspace now supports a complete offboarding case on one page. Its home screen starts before an audit, so a first-time visitor has to run it before seeing a concrete issue. Results and actions are still organized around a single case, and outstanding file-sharing and device findings appear as text. Policy citations, original findings and action history are nested under the same disclosure. Export leads to a JSON file, which is useful for tooling and harder to present to a manager. These findings come from the current screen and workflow implementation. [Mock workspace](../app/demo/enterprise/session.jsx) · [Presenter guide](live-demo.md#fully-simulated-enterprise-presentation)

## Implementation order

| Priority | Change | Acceptance criteria |
| --- | --- | --- |
| P0 · Home | Seed a clearly labeled sample audit on first entry. Put **Needs attention** first, with a prominent offboarding issue, separate Microsoft 365 and laptop rows, and a visible evidence gap. Use compact counts computed from that same audit. Keep **Run a new audit** available for the policy-to-audit walkthrough. | Within 10 seconds, a new visitor can identify the highest-priority issue and open it. Summary counts match the rows. Each row has a useful status and next action. |
| P0 · Case | Open offboarding from the queue. Start with what happened and which grants remain. Show the exact targets before approval, the partial result after execution, and the independent check that confirms removal. Put owner, latest checked time and scope alongside the current status. Preserve a link back to the work queue. | The user can explain why one grant remains after execution. A reload preserves the case state. The case closes only after the verification result confirms the approved scope. File and device issues retain their own status. |
| P0 · Report | Add a readable report page with initial findings, changes made, evidence used for verification and open follow-up. Put **Print or save PDF** beside the existing JSON export. Link each finding to its source evidence. | The report tells a coherent story on-screen and in print. The same saved result drives the report and queue. Unknown evidence stays visible. |
| P1 · Policies and collection | Add a short flow for a fresh audit. Start with sample documents or an upload, show the proposed audit checks and their cited clauses, then review requested sources before running. Surface disconnected or stale sources where they affect the result. | A user can trace a check to the original document and see which missing source prevents a conclusion. Scope selection survives a refresh once saved. |
| P1 · Consistency | Group navigation around **Home, Findings, Policies, Connections and Reports**. Place graph, device details and history in relevant case views. Use consistent labels, clear loading and error states, visible keyboard focus and an accessible status treatment. | Keyboard and mobile users can follow the same workflow. Existing mock deep links open meaningful screens. Live mode displays live data and existing permission gates. |

Display findings using plain status labels such as **Needs review**, **Awaiting approval**, **Needs retry**, **Missing evidence** and **Verified**. A completed execution should appear as **Awaiting verification** until independent evidence is available. Show risk counts by scope and freshness before introducing a readiness percentage.

## Demo and usability checks

1. Start with a sample audit on **Home**. Open the former employee finding directly from the queue.
2. Review the grants and approve the change. Show the PostgreSQL retry and verify the result.
3. Return to the queue and show that offboarding moved to **Verified** while the file, device and evidence issues remain open.
4. Open the readable report. Show the policy citation and verification evidence, then save the report.

Run an uncoached walkthrough with five first-time users across compliance, IT and stakeholder roles. Target at least four completing the core case and finding the report within five minutes. Ask each user to explain which access was verified and name one remaining item. Record the first hesitation, wrong destination and any status they misread. Review the mock flow first and then apply the validated layout to the live workspace using the existing evidence and approval APIs.
