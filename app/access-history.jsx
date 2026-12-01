"use client";
import { useEffect, useState } from "react";
import { Panel } from "./ui/workspace";

const systemNames = { postgres: "PostgreSQL", github: "GitHub", aws: "AWS", entra: "Entra ID", mysql: "MySQL", sqlserver: "SQL Server", okta: "Okta", ad: "Active Directory", snowflake: "Snowflake" };
const when = (t) => (t ? new Date(t).toLocaleString() : "");
const day = (t) => (t ? new Date(t).toLocaleDateString() : "");
const tone = { access: "critical", "no access": "passing", unknown: "warning", "not listed": "unknown" };

// "Who could read X on date T?" from the stored evidence.
export function AccessOnDate() {
  const [at, setAt] = useState(() => new Date().toISOString().slice(0, 10));
  const [target, setTarget] = useState("");
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  async function ask(e) {
    e?.preventDefault();
    setError("");
    const q = new URLSearchParams({ at: new Date(at + "T23:59:59").toISOString(), ...(target ? { target } : {}) });
    const res = await fetch("/api/v1/access-history?" + q);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return setError(body.error || "Could not load the history");
    setResult(body);
  }
  return (
    <Panel title="Access on a date">
      <p>Who could access what at the end of a given day, from the evidence collected up to then. Each source uses its latest report before that date; sources with no report yet are listed as not covered.</p>
      <form onSubmit={ask}>
        <label>Date <input type="date" value={at} onChange={(e) => setAt(e.target.value)} required /></label>{" "}
        <label>Table, system or source contains <input value={target} onChange={(e) => setTarget(e.target.value)} placeholder="salaries" /></label>{" "}
        <button>Show</button>
      </form>
      {error && <p role="alert" data-tone="critical">{error}</p>}
      {result && (
        <>
          <p>
            {result.access.length} {result.access.length === 1 ? "access" : "accesses"} on {day(result.at)}.{" "}
            Evidence used: {result.sources.map((s) => `${systemNames[s.system] ?? s.system} ${s.source} (${day(s.observedAt)}, ${s.ageHours} h old)`).join("; ") || "none"}.
            {result.notCovered.length > 0 && <span data-tone="warning"> Not covered yet: {result.notCovered.map((s) => s.source).join(", ")}.</span>}
          </p>
          {result.access.length > 0 && (
            <table>
              <thead><tr><th>Person</th><th>System</th><th>Account</th><th>Access to</th><th>Evidence from</th></tr></thead>
              <tbody>
                {result.access.map((a, i) => (
                  <tr key={i}>
                    <td><a href={"/leavers?employee=" + encodeURIComponent(a.employee)}>{a.employee}</a></td>
                    <td>{systemNames[a.system] ?? a.system}<br /><small>{a.source}</small></td>
                    <td>{a.account ?? "—"}</td>
                    <td>{a.target}{Array.isArray(a.paths) && a.paths.length > 0 && <><br /><small>{a.paths.map((p) => (Array.isArray(p) ? p.join(" → ") : p)).join(" · ")}</small></>}</td>
                    <td>{when(a.observed_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </Panel>
  );
}

// One person's access over time, with the removal steps.
export function PersonHistory({ employee }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    setData(null);
    fetch("/api/v1/access-history?timeline=1&employee=" + encodeURIComponent(employee))
      .then((r) => (r.ok ? r.json() : null)).then(setData).catch(() => setData(null));
  }, [employee]);
  if (!data || (!data.intervals.length && !data.events.length)) return null;
  return (
    <>
      <h3>History</h3>
      <table>
        <thead><tr><th>System</th><th>Account</th><th>Access to</th><th>State</th><th>From</th><th>Until</th></tr></thead>
        <tbody>
          {data.intervals.map((i, n) => (
            <tr key={n}>
              <td>{systemNames[i.system] ?? i.system}<br /><small>{i.source}</small></td>
              <td>{i.account ?? "—"}</td>
              <td>{i.target}</td>
              <td data-tone={tone[i.state]}>{i.state}</td>
              <td>{day(i.from)}</td>
              <td>{i.until ? day(i.until) : "now"}{!i.until && <><br /><small>last checked {day(i.lastSeen)}</small></>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {data.events.length > 0 && (
        <ul>{data.events.map((e, n) => <li key={n}>{when(e.at)} · {e.kind} ({systemNames[e.system] ?? e.system}{e.account ? " " + e.account : ""}){e.by ? " by " + e.by : ""}</li>)}</ul>
      )}
    </>
  );
}
