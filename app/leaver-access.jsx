"use client";
import { useEffect, useState } from "react";
import { Panel } from "./ui/workspace";

const names = { github: "GitHub", aws: "AWS IAM" };

export default function LeaverAccess() {
  const [reports, setReports] = useState(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    fetch("/api/v1/leaver-access")
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setReports)
      .catch(() => setError(true));
  }, []);
  return (
    <Panel title="Leaver access in other systems">
      <p>Latest GitHub and AWS IAM checks for people HR marks as terminated.</p>
      {error && <p role="alert">Leaver access reports unavailable.</p>}
      {reports?.length === 0 && <p>No reports yet. Run the GitHub or AWS relay command with --upload.</p>}
      {reports?.map(({ id, system, source, observed_at, report }) => {
        const retained = report.results.filter((r) => r.decision === "ACCESS_RETAINED");
        const unknown = report.results.filter((r) => r.decision === "UNKNOWN");
        const incomplete = Object.entries(report.coverage).filter(([, ok]) => !ok).map(([k]) => k);
        return (
          <details key={id} open={retained.length > 0}>
            <summary>
              {names[system]} · {source} · <span data-tone={retained.length ? "critical" : "passing"}>{retained.length} still have access</span>
              {unknown.length > 0 && <> · <span data-tone="warning">{unknown.length} unknown</span></>} · checked {new Date(observed_at).toLocaleString()}
            </summary>
            {incomplete.length > 0 && <p data-tone="warning">Not fully covered: {incomplete.join(", ")}</p>}
            <ul>
              {retained.map((r) => (
                <li key={r.employeeId}>
                  <strong>{r.employeeId}</strong> ({r.account}) · {r.paths.join(" · ")}
                </li>
              ))}
              {unknown.map((r) => (
                <li key={r.employeeId}>{r.employeeId} · unknown · {r.reason}</li>
              ))}
            </ul>
          </details>
        );
      })}
    </Panel>
  );
}
