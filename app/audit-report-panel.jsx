"use client";
import { useEffect, useState } from "react";
import { Panel } from "./ui/workspace";

function save(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function AuditReportPanel() {
  const [register, setRegister] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [check, setCheck] = useState(null);
  const load = () => fetch("/api/v1/reports/audit").then((r) => (r.ok ? r.json() : [])).then(setRegister).catch(() => setRegister([]));
  useEffect(() => { load(); }, []);

  async function generate() {
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/v1/reports/audit", { method: "POST" });
      if (!res.ok) throw Error("The report could not be generated (HTTP " + res.status + ")");
      const id = res.headers.get("X-Report-Id");
      save(await res.blob(), "complyos-audit-" + id + ".pdf");
      setMessage("Report " + id + " issued and signed.");
      load();
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function verify(file) {
    if (!file) return;
    setCheck(null);
    const res = await fetch("/api/v1/reports/verify", { method: "POST", headers: { "Content-Type": "application/pdf" }, body: file });
    setCheck(res.ok ? await res.json() : { valid: false, reason: "Verification failed (HTTP " + res.status + ")" });
  }
  return (
    <Panel title="Signed audit report">
      <p>
        One PDF with open access per person, every removal with who requested, approved and verified it, public
        Microsoft 365 files, laptop scan counts, coverage gaps, AI use and an index of all evidence. Each report is
        signed and recorded so an auditor can confirm it was not changed.
      </p>
      <p>
        <button disabled={busy} onClick={generate}>{busy ? "Generating…" : "Generate signed PDF"}</button>{" "}
        <a href="/api/v1/reports/signing-key?format=pem">Download public key</a>
      </p>
      {message && <p role="status">{message}</p>}
      <label>
        Verify a report PDF{" "}
        <input type="file" accept="application/pdf" onChange={(e) => verify(e.target.files[0])} />
      </label>
      {check && (
        <p data-tone={check.valid ? "passing" : "critical"}>
          {check.valid
            ? `Valid: report ${check.id}, issued ${new Date(check.issuedAt).toLocaleString()} by ${check.issuedBy}. The file is unchanged.`
            : "Not valid: " + check.reason}
        </p>
      )}
      {register?.length > 0 && (
        <details>
          <summary>Report register ({register.length})</summary>
          <table>
            <thead><tr><th>Issued</th><th>By</th><th>Open access</th><th>Verified removals</th><th>SHA-256</th><th></th></tr></thead>
            <tbody>
              {register.map((r) => (
                <tr key={r.id}>
                  <td>{new Date(r.created_at).toLocaleString()}</td>
                  <td>{r.generated_by}</td>
                  <td>{r.summary.openAccessPaths}</td>
                  <td>{r.summary.removalsVerified}</td>
                  <td><small>{r.sha256.slice(0, 16)}…</small></td>
                  <td><a href={`/api/v1/reports/audit?id=${r.id}&format=signature`}>Signature</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </Panel>
  );
}
