"use client";
import { useEffect, useState } from "react";
import { Panel } from "./ui/workspace";

const secrets = new Set(["private key", "AWS access key", "GitHub token", "Slack token", "API key or password in code"]);

export default function DeviceScans() {
  const [scans, setScans] = useState(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    fetch("/api/v1/device-scans")
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setScans)
      .catch(() => setError(true));
  }, []);
  return (
    <Panel title="Laptop data scan">
      <p>
        Personal data and secrets found in the folders IT approved for scanning. Only categories
        and counts are collected. File contents never leave the laptop.
      </p>
      {error && <p role="alert">Laptop scans unavailable.</p>}
      {scans?.length === 0 && <p>No laptop scans yet. Install the content scan collector on enrolled laptops.</p>}
      {scans?.map((s) => {
        const notInspected = Object.entries(s.stats.not_inspected ?? {});
        return (
          <details key={s.device} open={s.findings.length > 0}>
            <summary>
              {s.device} · <span data-tone={s.findings.length ? "critical" : "passing"}>{s.stats.with_findings ?? 0} files with findings</span>{" "}
              of {s.stats.inspected ?? 0} inspected · {new Date(s.observed).toLocaleString()}
              {s.partial && <> · <span data-tone="warning">partial scan</span></>}
            </summary>
            {Object.keys(s.totals).length > 0 && (
              <p>
                {Object.entries(s.totals).map(([k, v]) => (
                  <span key={k} data-tone={secrets.has(k) ? "critical" : "warning"}>
                    {k}: {s.confidence?.[k] ? `${s.confidence[k].high} confirmed, ${v - s.confidence[k].high} to review` : v} ·{" "}
                  </span>
                ))}
              </p>
            )}
            {s.stats.password_protected > 0 && <p>{s.stats.password_protected} password-protected Office or PDF files.</p>}
            {s.distinct && Object.keys(s.distinct).length > 0 && (
              <p>Distinct identifiers in production files: {Object.entries(s.distinct).map(([k, v]) => k + " " + v).join(", ")}</p>
            )}
            {(s.stats.duplicates > 0 || Object.keys(s.otherTotals ?? {}).length > 0) && (
              <p><small>Not in the counts above: {[s.stats.duplicates ? s.stats.duplicates + " duplicate files" : null,
                ...Object.entries(s.otherTotals ?? {}).map(([env, t]) => env + " copies (" + Object.entries(t).map(([k, v]) => k + " " + v).join(", ") + ")")].filter(Boolean).join("; ")}</small></p>
            )}
            {notInspected.length > 0 && (
              <p data-tone="warning">Not inspected: {notInspected.map(([k, v]) => v + " (" + k + ")").join(", ")}</p>
            )}
            <table>
              <thead><tr><th>File</th><th>Type</th><th>Found</th><th>Protection</th><th>Modified</th></tr></thead>
              <tbody>
                {s.findings.slice(0, 50).map((f) => (
                  <tr key={f.file + (f.fingerprint ?? f.sha256)}>
                    <td>{f.file}</td>
                    <td>{f.kind}</td>
                    <td>{Object.entries(f.categories).map(([k, v]) => k + " ×" + v + (f.confidence?.[k]?.high ? " (" + f.confidence[k].high + " confirmed)" : "")).join(", ")}</td>
                    <td data-tone={f.protection === "password" ? "passing" : f.protection === "none" ? "warning" : undefined}>{f.protection === "password" ? "Password" : f.protection === "none" ? "None" : "-"}</td>
                    <td>{new Date(f.modified).toLocaleDateString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        );
      })}
    </Panel>
  );
}
