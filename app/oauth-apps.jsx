"use client";
import { useEffect, useState } from "react";
import { Panel } from "./ui/workspace";

const tone = { high: "critical", medium: "warning", low: "unknown" };

// Apps with OAuth access to the Microsoft tenant, highest risk first.
export default function OAuthApps() {
  const [reports, setReports] = useState(null);
  const [error, setError] = useState("");
  const [all, setAll] = useState(false);
  useEffect(() => {
    fetch("/api/v1/oauth-apps").then((r) => (r.ok ? r.json() : Promise.reject())).then(setReports).catch(() => setError("App inventory unavailable."));
  }, []);
  return (
    <Panel title="Apps with access to Microsoft 365">
      {error && <p role="alert">{error}</p>}
      {!reports ? <p role="status">Loading…</p> : !reports.length ? (
        <p>No app inventory yet. Run <code>node relay/entra-apps.mjs --upload</code> on the Entra relay.</p>
      ) : reports.map((r) => {
        const apps = all ? r.apps : r.apps.filter((a) => a.risk !== "low");
        return (
          <div key={r.source}>
            <p>
              {r.source}: {r.summary.apps} apps, <strong>{r.summary.high} high risk</strong>, {r.summary.thirdParty} from third parties ·{" "}
              <small>read {new Date(r.observedAt).toLocaleString()}{r.coverage.complete ? "" : " · incomplete: " + r.errors.join("; ")}</small>
            </p>
            <table>
              <thead><tr><th>App</th><th>Publisher</th><th>Risk</th><th>Can reach</th><th>Consent</th></tr></thead>
              <tbody>
                {apps.map((a) => (
                  <tr key={a.appId}>
                    <td>{a.name}{a.enabled ? "" : <><br /><small>disabled</small></>}</td>
                    <td>{a.publisher ?? "—"}<br /><small>{a.owner}{a.owner === "third-party" ? (a.verifiedPublisher ? ", verified" : ", not verified") : ""}</small></td>
                    <td data-tone={tone[a.risk]}>{a.risk}<br /><small>{a.reasons.join("; ")}</small></td>
                    <td><small>{[...a.application.map((s) => s + " (app)"), ...a.delegated.flatMap((d) => d.scopes)].join(", ") || "—"}</small></td>
                    <td><small>{a.delegated.map((d) => d.allUsers ? "all users" : d.users + " users").join(", ") || (a.application.length ? "admin (application)" : "—")}</small></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
      {reports?.length ? <label><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show low-risk apps</label> : null}
    </Panel>
  );
}
