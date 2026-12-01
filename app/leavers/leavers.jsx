"use client";
import { useCallback, useEffect, useState } from "react";
import { Panel } from "../ui/workspace";
import { PersonHistory } from "../access-history";
import IncidentInvestigation from "../incident-investigation";

const systemNames = { postgres: "PostgreSQL", github: "GitHub", aws: "AWS IAM", entra: "Microsoft Entra ID", mysql: "MySQL", sqlserver: "SQL Server", okta: "Okta", ad: "Active Directory", snowflake: "Snowflake" };
const stateText = {
  proposed: ["Waiting for approval", "warning"],
  approved: ["Approved, waiting for the executor", "warning"],
  leased: ["Being removed", "warning"],
  executed: ["Removed, waiting for the re-check", "warning"],
  verified: ["Removed and verified", "passing"],
  rejected: ["Rejected", "unknown"],
  failed: ["Removal failed", "critical"],
  reopened: ["Re-check still found access", "critical"],
  expired: ["Approval expired before execution", "unknown"],
};
const tone = { "access open": "critical", "needs evidence": "warning", clear: "passing" };

async function post(body) {
  const res = await fetch("/api/v1/access-removals", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(data.error || "Request failed");
  return data;
}

export default function Leavers() {
  const [people, setPeople] = useState(null);
  const [meta, setMeta] = useState({ removals: [] });
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [p, r] = await Promise.all([
        fetch("/api/v1/leavers").then((x) => (x.ok ? x.json() : Promise.reject())),
        fetch("/api/v1/access-removals").then((x) => (x.ok ? x.json() : Promise.reject())),
      ]);
      setPeople(p);
      setMeta(r);
      setSelected((s) => s ?? new URLSearchParams(window.location.search).get("employee") ?? p[0]?.employeeId ?? null);
    } catch {
      setError("People view unavailable. Reload to try again.");
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function act(body) {
    setBusy(true);
    setError("");
    try {
      await post(body);
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  const person = people?.find((p) => p.employeeId === selected);
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {people?.length === 0 && <p>No open cases. Upload leaver checks from the relay to see people here.</p>}
      {people?.length > 0 && (
        <Panel title={"People (" + people.length + ")"}>
          <table>
            <thead><tr><th>Person</th><th>Status</th><th>Access open</th><th>Unknown</th><th>Removals in progress</th><th>Data on laptop</th></tr></thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.employeeId} aria-selected={p.employeeId === selected}>
                  <td><button onClick={() => setSelected(p.employeeId)}>{p.employeeId}</button></td>
                  <td data-tone={tone[p.status]}>{p.status}</td>
                  <td>{p.open}</td>
                  <td>{p.unknown}</td>
                  <td>{p.pending}</td>
                  <td>{p.dataOnLaptop ? "Yes" : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}
      {person && (
        <Panel title={person.employeeId}>
          {!meta.can_propose && <p data-tone="warning">Sign in with an individual account to request removals.</p>}
          <table>
            <thead><tr><th>System</th><th>Account</th><th>Access</th><th>Removal</th><th></th></tr></thead>
            <tbody>
              {person.systems.map((s, i) => {
                const [label, t] = s.removal ? stateText[s.removal.state] : [];
                const removal = s.removal && meta.removals.find((r) => r.id === s.removal.id);
                return (
                  <tr key={i}>
                    <td>{systemNames[s.system]}<br /><small>{s.source}</small></td>
                    <td>{s.account ?? "—"}</td>
                    <td data-tone={s.decision === "ACCESS_RETAINED" ? "critical" : s.decision === "UNKNOWN" ? "warning" : "passing"}>
                      {s.decision === "ACCESS_RETAINED" ? s.paths.join(" · ") : s.decision === "UNKNOWN" ? "Unknown: " + s.reason : "No access"}
                      <br /><small>checked {new Date(s.observedAt).toLocaleString()}</small>
                    </td>
                    <td>
                      {s.removal ? (
                        <>
                          <span data-tone={t}>{label}</span>
                          <br /><small>requested by {s.removal.proposer}{s.removal.approver ? ", decided by " + s.removal.approver : ""}</small>
                          {s.removal.state === "approved" && s.removal.approval_expires_at && <><br /><small>approval valid until {new Date(s.removal.approval_expires_at).toLocaleString()}</small></>}
                          {s.removal.attempts > 1 && <><br /><small>{s.removal.attempts} execution attempts</small></>}
                          {s.removal.receipt?.detail && <><br /><small>{s.removal.receipt.detail}</small></>}
                        </>
                      ) : s.system === "postgres" ? (
                        <small>Use the database removal flow in Operations</small>
                      ) : "—"}
                    </td>
                    <td>
                      {s.system === "postgres" && s.decision === "ACCESS_RETAINED" && (
                        <a href="/operations#access-incidents">Open in Operations →</a>
                      )}
                      {s.canPropose && meta.can_propose && (
                        <button disabled={busy} onClick={() => act({ op: "propose", employee: person.employeeId, system: s.system, source: s.source, reason: "Leaver still has " + s.paths.join(", ") })}>
                          Request removal
                        </button>
                      )}
                      {removal?.can_decide && (
                        <>
                          <button disabled={busy} onClick={() => act({ op: "approve", id: removal.id })}>Approve</button>{" "}
                          <button disabled={busy} onClick={() => act({ op: "reject", id: removal.id })}>Reject</button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {person.systems.some((s) => s.canPropose) && meta.actions && (
            <details>
              <summary>What each removal does</summary>
              <ul>{Object.entries(meta.actions).map(([k, a]) => <li key={k}><strong>{systemNames[k]}</strong>: {a.label}</li>)}</ul>
            </details>
          )}
          <PersonHistory employee={person.employeeId} />
          <IncidentInvestigation person={person.employeeId} />
          {person.laptops.length > 0 && (
            <>
              <h3>Laptops</h3>
              <ul>
                {person.laptops.map((l) => (
                  <li key={l.device}>
                    {l.device}: {l.withFindings} files with personal data or secrets
                    {Object.keys(l.totals).length > 0 && " (" + Object.entries(l.totals).map(([k, v]) => k + " " + v).join(", ") + ")"}
                    {l.partial && " · partial scan"}
                  </li>
                ))}
              </ul>
              <p><small>Collect or wipe the laptop according to your offboarding procedure before closing the case.</small></p>
            </>
          )}
        </Panel>
      )}
    </>
  );
}
