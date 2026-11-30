"use client";
import { useCallback, useEffect, useState } from "react";
import { Panel } from "./ui/workspace";

const states = {
  proposed: ["Waiting for approval", "warning"], approved: ["Approved, waiting for the executor", "warning"],
  leased: ["Being fixed", "warning"], executed: ["Links removed, waiting for the re-scan", "warning"],
  verified: ["Fixed and verified", "passing"], rejected: ["Rejected", "unknown"], failed: ["Fix failed", "critical"],
  reopened: ["Re-scan still found a public link", "critical"],
  expired: ["Approval expired before execution", "unknown"],
};
const decisionText = {
  PUBLIC_WITH_PERSONAL_DATA: ["Personal data", "critical"],
  PUBLIC_NOT_INSPECTED: ["Not inspected", "warning"],
  PUBLIC_NO_PERSONAL_DATA_FOUND: ["No personal data found", "unknown"],
};
const active = new Set(["proposed", "approved", "leased", "executed"]);

export default function PublicFiles() {
  const [reviews, setReviews] = useState(null);
  const [meta, setMeta] = useState({ removals: [] });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const [r, m] = await Promise.all([
        fetch("/api/v1/sharing-reviews").then((x) => (x.ok ? x.json() : Promise.reject())),
        fetch("/api/v1/access-removals").then((x) => (x.ok ? x.json() : Promise.reject())),
      ]);
      setReviews(r);
      setMeta(m);
    } catch {
      setError("Sharing reviews unavailable.");
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  async function act(body) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/v1/access-removals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Error(data.error || "Request failed");
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel title="Files shared with anyone (Microsoft 365)">
      <p>SharePoint and OneDrive files with an "Anyone with the link" sharing link, and whether they contain personal data. File contents stay on the relay.</p>
      {error && <p role="alert">{error}</p>}
      {reviews?.length === 0 && <p>No sharing reviews yet. Run relay/m365-sharing.mjs with --upload.</p>}
      {reviews?.map((r) => (
        <details key={r.id} open>
          <summary>
            {r.source} · <span data-tone={r.summary.withPersonalData ? "critical" : "passing"}>{r.summary.withPersonalData} public files with personal data</span>
            {" "}· {r.summary.public} public in total · {r.stats.files.toLocaleString()} files checked · {new Date(r.observedAt).toLocaleString()}
            {!r.coverage.complete && <> · <span data-tone="warning">partial scan</span></>}
          </summary>
          <table>
            <thead><tr><th>File</th><th>Contains</th><th>Link</th><th>Fix</th><th></th></tr></thead>
            <tbody>
              {r.findings.map((f) => {
                const [label, tone] = decisionText[f.decision];
                const fix = f.fix && meta.removals.find((x) => x.id === f.fix.id);
                return (
                  <tr key={f.driveId + f.itemId}>
                    <td><a href={f.webUrl} target="_blank" rel="noreferrer">{f.name}</a><br /><small>{f.site} · {f.library}</small></td>
                    <td data-tone={tone}>{label}{f.categories && Object.keys(f.categories).length ? ": " + Object.entries(f.categories).map(([k, v]) => k + " ×" + v).join(", ") : ""}{f.reason ? <><br /><small>{f.reason}</small></> : null}</td>
                    <td>{f.links.map((l) => (l.type === "edit" ? "Anyone can edit" : "Anyone can view") + (l.expires ? " until " + new Date(l.expires).toLocaleDateString() : ", no expiry")).join("; ")}</td>
                    <td>{f.fix ? <span data-tone={states[f.fix.state][1]}>{states[f.fix.state][0]}</span> : "—"}</td>
                    <td>
                      {meta.can_propose && !(f.fix && active.has(f.fix.state)) && (
                        <button disabled={busy} onClick={() => act({ op: "propose_sharing", source: r.source, driveId: f.driveId, itemId: f.itemId, reason: "Public link on " + label.toLowerCase() + " file" })}>Request link removal</button>
                      )}
                      {fix?.can_decide && (
                        <>
                          <button disabled={busy} onClick={() => act({ op: "approve", id: fix.id })}>Approve</button>{" "}
                          <button disabled={busy} onClick={() => act({ op: "reject", id: fix.id })}>Reject</button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {r.verifiedFixes.length > 0 && <p data-tone="passing">{r.verifiedFixes.length} public links removed and verified.</p>}
        </details>
      ))}
    </Panel>
  );
}
