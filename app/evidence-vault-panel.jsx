"use client";
import { useCallback, useEffect, useState } from "react";
import { Panel } from "./ui/workspace";

export default function EvidenceVaultPanel() {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    fetch("/api/v1/evidence-vault").then((r) => (r.ok ? r.json() : null)).then(setStatus).catch(() => setStatus(null));
  }, []);
  useEffect(() => { load(); }, [load]);
  async function seal() {
    setBusy(true);
    await fetch("/api/v1/evidence-vault", { method: "POST" });
    setBusy(false);
    load();
  }
  return (
    <Panel title="Evidence vault">
      <p>Every piece of evidence, approval, removal, report and settings change is chained by hash. Changing or deleting any record breaks the chain.</p>
      {!status ? <p>Loading…</p> : (
        <>
          <p data-tone={status.valid ? "passing" : "critical"}>
            <strong>{status.valid ? "Intact" : "Tampering detected"}</strong> · {status.entries} entries
            {status.lastCheckpoint ? " · last sealed at entry " + status.lastCheckpoint.seq + " on " + new Date(status.lastCheckpoint.created_at).toLocaleString() + " by " + status.lastCheckpoint.signed_by : " · not sealed yet"}
          </p>
          {status.problems.length > 0 && (
            <ul>{status.problems.slice(0, 10).map((p, i) => <li key={i} data-tone="critical">Entry {p.seq}: {p.problem}{p.table ? " (" + p.table + ")" : ""}</li>)}</ul>
          )}
          <p>
            <button disabled={busy} onClick={seal}>Seal now (signed checkpoint)</button>{" "}
            <a href="/api/v1/evidence-vault?export=1">Export for auditors</a>
          </p>
          <p><small>Auditors verify an export offline with <code>node scripts/verify-vault.mjs export.json public-key.pem</code>. Generating an audit report also seals the vault.</small></p>
        </>
      )}
    </Panel>
  );
}
