"use client";
import { useEffect, useState } from "react";

const kindTone = { template: "passing", "test data": "passing", "real record": "critical", unclear: "warning" };

// Metadata-only AI help for one classified system: suggested categories for unclassified columns,
// and a template / test data / real record triage of medium-confidence hits.
export default function DataSuggestions({ source }) {
  const [models, setModels] = useState({});
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [key, setKey] = useState("");
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    fetch("/api/ai").then((r) => (r.ok ? r.json() : { models: {} })).then((d) => setModels(d.models ?? {})).catch(() => setModels({}));
  }, []);
  async function run() {
    setBusy(true);
    setError("");
    try {
      const body = { source, ...(provider ? { provider, model, ...(key ? { key } : {}) } : {}) };
      const res = await fetch("/api/v1/classifications/suggest", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || "Suggestions failed");
      setResult(data);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details>
      <summary>Suggestions from names (no data values)</summary>
      <p><small>Suggests categories for columns the rules did not classify, from table and column names only, and sorts hits that need review into template, test data or real record from their context (location, environment, match ratio). No values are read or sent.</small></p>
      <label>Using <select value={provider} onChange={(e) => { setProvider(e.target.value); setModel(models[e.target.value]?.[0] ?? ""); }}>
        <option value="">Built-in rules (no AI)</option>
        {Object.keys(models).map((p) => <option key={p} value={p}>AI · {p}</option>)}
      </select></label>
      {provider && <> <select aria-label="Model" value={model} onChange={(e) => setModel(e.target.value)}>{models[provider].map((m) => <option key={m}>{m}</option>)}</select>{" "}
        <input type="password" aria-label="API key" placeholder="API key" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} /></>}{" "}
      <button disabled={busy} onClick={run}>{busy ? "Working…" : "Suggest"}</button>
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <p><strong>Possible categories</strong> · {result.suggestions.mode === "model" ? "AI" : "rules"}{result.suggestions.fallback ? " (AI unavailable: " + result.suggestions.fallback + ")" : ""}</p>
          {result.suggestions.suggestions.length ? (
            <ul>{result.suggestions.suggestions.map((s) => <li key={s.id}>{s.table}.{s.column}: {s.category} <small>({s.reason})</small></li>)}</ul>
          ) : <p><small>No suggestions.</small></p>}
          <p><strong>Hits that need review</strong> · {result.triage.mode === "model" ? "AI" : "rules"}{result.triage.fallback ? " (AI unavailable: " + result.triage.fallback + ")" : ""}</p>
          {result.triage.decisions.length ? (
            <table>
              <thead><tr><th>Where</th><th>Category</th><th>Looks like</th><th>Why</th></tr></thead>
              <tbody>{result.triage.decisions.map((d) => (
                <tr key={d.id}><td>{d.table}.{d.column}</td><td>{d.category}</td><td data-tone={kindTone[d.kind]}>{d.kind}</td><td><small>{d.reason}</small></td></tr>
              ))}</tbody>
            </table>
          ) : <p><small>No hits need review.</small></p>}
          <p><small>{result.note}</small></p>
        </>
      )}
    </details>
  );
}
