"use client";
import { useCallback, useEffect, useState } from "react";

const resultText = { found: ["Found", "passing"], missed: ["Missed: blind spot", "critical"], waiting: ["Not scanned since planting", "unknown"] };
const when = (t) => (t ? new Date(t).toLocaleString() : "-");

// Coverage with a denominator, and canary tests (planted test values the next scan must find).
export default function Coverage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    fetch("/api/v1/coverage").then((r) => (r.ok ? r.json() : Promise.reject())).then(setData).catch(() => setError("Coverage could not be loaded."));
  }, []);
  useEffect(() => { load(); }, [load]);
  async function send(body) {
    setError("");
    const res = await fetch("/api/v1/coverage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) return setError(out.error || "That did not work.");
    load();
  }
  if (!data) return <p role="status">{error || "Loading coverage…"}</p>;
  const { coverage: c, canaries } = data;
  return (
    <>
      <p><strong>{c.headline}.</strong> Every known laptop and system stays in the count until it reports.</p>
      <table>
        <thead><tr><th>Kind</th><th>Estimated</th><th>Covered</th><th>Not covered</th></tr></thead>
        <tbody>
          <tr><td>Laptops (encryption, {c.windows.laptopPostureDays} days)</td><td>{c.laptops.estimated}</td>
            <td data-tone={c.laptops.posture === c.laptops.estimated ? "passing" : "warning"}>{c.laptops.posture}</td><td><small>{c.laptops.notCovered.join(", ") || "—"}</small></td></tr>
          <tr><td>Laptops (data scan, {c.windows.laptopScanDays} days)</td><td>{c.laptops.estimated}</td><td>{c.laptops.scanned}</td><td>—</td></tr>
          <tr><td>Data systems ({c.windows.systemDays} days)</td><td>{c.systems.estimated}</td>
            <td data-tone={c.systems.covered === c.systems.estimated ? "passing" : "warning"}>{c.systems.covered}</td><td><small>{c.systems.notCovered.join(", ") || "—"}</small></td></tr>
        </tbody>
      </table>
      <details>
        <summary>Canary tests ({canaries.length})</summary>
        <p><small>Plant a test value (for example a valid test Aadhaar or PAN) in a table, SharePoint library or laptop folder, then record where and what kind here. Never enter the value. The next scan of that place must find it.</small></p>
        {canaries.length ? (
          <table>
            <thead><tr><th>System</th><th>Location</th><th>Kind</th><th>Planted</th><th>Result</th><th></th></tr></thead>
            <tbody>
              {canaries.map((x) => (
                <tr key={x.id}>
                  <td>{x.source}</td><td>{x.location}</td><td>{x.category}</td><td>{when(x.planted_at)}</td>
                  <td data-tone={resultText[x.result][1]}>{resultText[x.result][0]}{x.scannedAt ? <><br /><small>{when(x.scannedAt)}</small></> : null}</td>
                  <td><button onClick={() => send({ op: "remove", id: x.id })}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        <form onSubmit={(e) => { e.preventDefault(); const f = e.target.elements;
          send({ op: "plant", kind: f.kind.value, source: f.source.value.trim(), location: f.location.value.trim(), category: f.category.value.trim() }); e.target.reset(); }}>
          <label>Where <select name="kind"><option value="table">Database table</option><option value="library">SharePoint library</option><option value="laptop-file">Laptop file</option></select></label>{" "}
          <label>System <input name="source" placeholder="payroll-db or LT-104" required /></label>{" "}
          <label>Location <input name="location" placeholder="public.customers or folder-1/hr/test.xlsx" required /></label>{" "}
          <label>Kind of value <input name="category" placeholder="aadhaar" pattern="[a-z_]{2,40}" required /></label>{" "}
          <button>Record canary</button>
        </form>
      </details>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
