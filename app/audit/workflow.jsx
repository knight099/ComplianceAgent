"use client";
import { useCallback, useEffect, useState } from "react";
import { Panel } from "../ui/workspace";
import AuditPlanner from "../audit-plan/planner";
import AuditReportPanel from "../audit-report-panel";
import Coverage from "./coverage";

const steps = [
  ["policies", "Company policies"],
  ["plan", "Audit plan"],
  ["collect", "Collect evidence"],
  ["findings", "Findings"],
  ["fix", "Fix and verify"],
  ["report", "Report"],
];
const evidenceText = {
  collected: ["Collected", "passing"],
  stale: ["Older than 24 hours", "warning"],
  "before plan": ["Collected before this plan", "warning"],
  missing: ["Not connected", "critical"],
  incomplete: ["Some sources have not reported", "critical"],
  "not configured": ["Not used", "unknown"],
};
const when = (t) => (t ? new Date(t).toLocaleString() : "never");

export default function AuditWorkflow() {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState("");
  const [replan, setReplan] = useState(false);
  const load = useCallback(() => {
    fetch("/api/v1/audit")
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setStatus)
      .catch(() => setError("The audit status could not be loaded."));
  }, []);
  useEffect(() => { load(); }, [load]);

  async function approve(plan, docs) {
    setError("");
    const res = await fetch("/api/v1/audit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op: "approve_plan", plan, docs }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return setError(data.error || "The plan could not be approved.");
    setReplan(false);
    load();
  }

  if (!status) return <p role="status">{error || "Loading…"}</p>;
  const { plan, evidence, findings, fixes, lastReport } = status;
  return (
    <>
      <ol aria-label="Audit steps" style={{ display: "flex", flexWrap: "wrap", gap: "8px 16px", listStyle: "none", padding: 0 }}>
        {steps.map(([id, label], i) => (
          <li key={id} data-tone={status.steps[id] === "done" ? "passing" : status.steps[id] === "current" ? "warning" : "unknown"}>
            <a href={"#step-" + id}>{i + 1}. {label}{status.steps[id] === "done" ? " ✓" : ""}</a>
          </li>
        ))}
      </ol>
      {error && <p role="alert">{error}</p>}

      <section id="step-policies">
        {(!plan || replan) ? (
          <>
            <h2>1–2. Company policies and audit plan</h2>
            <p>Upload the policies this audit is based on. ComplyOS proposes checks that cite the policy lines. Approving the plan records who approved it and when.</p>
            <AuditPlanner onApprove={approve} />
          </>
        ) : (
          <Panel title="1–2. Approved audit plan">
            <p>
              Approved by {plan.approvedBy} on {when(plan.approvedAt)} · built with {plan.mode === "model" ? "AI" : "built-in rules"} from{" "}
              {plan.documents.join(", ")}
            </p>
            <ul>
              {plan.checks.map((c) => (
                <li key={c.id}>
                  <strong>{c.title}</strong> · <small>{c.citations.map((x) => x.file + " line " + x.line).join("; ")}</small>
                </li>
              ))}
            </ul>
            <button onClick={() => setReplan(true)}>Start a new audit plan</button>
          </Panel>
        )}
      </section>

      {plan && !replan && (
        <>
          <section id="step-collect">
            <Panel title="3. Collect evidence">
              <Coverage />
              <p>Relays on your network collect evidence read-only. Each system the plan needs must be collected after the plan was approved, from every source and enrolled laptop. A system is only as current as its oldest source.</p>
              <table>
                <thead><tr><th>System</th><th>Status</th><th>Last collected</th><th>How to collect</th></tr></thead>
                <tbody>
                  {evidence.map((e) => (
                    <tr key={e.id}>
                      <td>{e.name}{e.optional ? " (optional)" : ""}{e.sources > 1 ? <><br /><small>{e.sources} sources</small></> : null}</td>
                      <td data-tone={evidenceText[e.state][1]}>
                        {evidenceText[e.state][0]}
                        {e.missingSources?.length ? <><br /><small>Not reported: {e.missingSources.join(", ")}</small></> : null}
                        {e.staleSources?.length ? <><br /><small>Older than 24 hours: {e.staleSources.join(", ")}</small></> : null}
                      </td>
                      <td>{when(e.collectedAt)}{e.sources > 1 ? <><br /><small>oldest source</small></> : null}</td>
                      <td><code>{e.how}</code></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button onClick={load}>Refresh</button>
            </Panel>
          </section>

          <section id="step-findings">
            <Panel title="4. Findings">
              <table>
                <thead><tr><th>Check</th><th>Result</th><th>Unknown</th><th>Evidence</th></tr></thead>
                <tbody>
                  {findings.map((f) => (
                    <tr key={f.id}>
                      <td>{f.title}</td>
                      <td data-tone={f.open ? "critical" : f.ready ? "passing" : "unknown"}>{f.ready || f.open ? f.detail : "Waiting for evidence"}</td>
                      <td data-tone={f.unknown ? "warning" : undefined}>{f.unknown || "—"}</td>
                      <td>{f.ready ? "Complete" : "Incomplete"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p><a href="/operations">Open the detailed findings in Operations →</a></p>
            </Panel>
          </section>

          <section id="step-fix">
            <Panel title="5. Fix and verify">
              <p>
                <strong data-tone={fixes.peopleWithOpenAccess ? "critical" : "passing"}>{fixes.peopleWithOpenAccess}</strong> people with open access ·{" "}
                <strong>{fixes.removalsInProgress}</strong> removals in progress · <strong data-tone="passing">{fixes.removalsVerified}</strong> removals verified ·{" "}
                <strong data-tone={fixes.publicFiles ? "critical" : "passing"}>{fixes.publicFiles}</strong> public files with personal data
              </p>
              <p>
                <a href="/leavers">Fix access by person →</a>{" · "}
                <a href="/operations#access-incidents">Database removals →</a>{" · "}
                <a href="/operations">Public files →</a>
              </p>
              <p><small>Every removal needs a second person's approval and is marked done only after a fresh read-only check.</small></p>
            </Panel>
          </section>

          <section id="step-report">
            {lastReport && <p>Last report: {when(lastReport.createdAt)} by {lastReport.by}</p>}
            <AuditReportPanel />
          </section>
        </>
      )}
    </>
  );
}
