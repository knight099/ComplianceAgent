"use client";
import { useEffect, useState } from "react";

const riskTone = { high: "critical", medium: "warning", low: "passing", unknown: "unknown" };

// incident: one database access incident; person: an employee ID, investigated across every system.
export default function IncidentInvestigation({ incident, person }) {
  const [models, setModels] = useState({});
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [key, setKey] = useState("");
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/ai")
      .then((r) => (r.ok ? r.json() : { models: {} }))
      .then((d) => setModels(d.models ?? {}))
      .catch(() => setModels({}));
  }, []);

  async function run() {
    setBusy(true);
    setError("");
    try {
      const body = person ? { employee: person } : { review: incident.opening_review, employee: incident.employee, resource: incident.resource };
      if (provider) Object.assign(body, { provider, model, ...(key ? { key } : {}) });
      const res = await fetch(person ? "/api/v1/people/investigate" : "/api/v1/access-incidents/investigate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || "Investigation failed");
      setResult(data);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset>
      <legend>{person ? "Investigate across all systems" : "Investigate"}</legend>
      {person && <p><small>Reads this person's access in every connected system, the access history and removals. An AI agent sees aliases and categories only, never names, accounts or data values.</small></p>}
      <label>
        Investigator{" "}
        <select value={provider} onChange={(e) => { setProvider(e.target.value); setModel(models[e.target.value]?.[0] ?? ""); }}>
          <option value="">Built-in rules (no AI)</option>
          {Object.keys(models).map((p) => <option key={p} value={p}>AI agent · {p}</option>)}
        </select>
      </label>
      {provider && (
        <>
          {" "}
          <select aria-label="Model" value={model} onChange={(e) => setModel(e.target.value)}>
            {models[provider].map((m) => <option key={m}>{m}</option>)}
          </select>{" "}
          <input type="password" aria-label="API key" placeholder="API key" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
        </>
      )}{" "}
      <button disabled={busy} onClick={run}>{busy ? "Investigating…" : "Investigate"}</button>
      {error && <p role="alert">{error}</p>}
      {result && (
        <div>
          <p>
            <strong data-tone={riskTone[result.risk]}>Risk: {result.risk}</strong> ·{" "}
            {result.mode === "model" ? "AI agent" : "Built-in rules"}
            {result.fallback ? " (AI unavailable: " + result.fallback + ")" : ""}
          </p>
          <p>{result.summary}</p>
          {result.findings.length > 0 && (
            <ul>
              {result.findings.map((f, i) => (
                <li key={i}>{f.statement} <small>[{f.evidence.join(", ")}]</small></li>
              ))}
            </ul>
          )}
          {result.droppedFindings > 0 && <p><small>{result.droppedFindings} AI statements without evidence were removed.</small></p>}
          {result.recommendations.length > 0 && (
            <>
              <p><strong>Recommended next steps</strong> (proposals only, approval still required)</p>
              <ol>
                {result.recommendations.map((r, i) => <li key={i}>{r.label}: {r.reason}</li>)}
              </ol>
            </>
          )}
          {result.steps?.length > 0 && (
            <details>
              <summary>Agent steps ({result.steps.length})</summary>
              <ol>{result.steps.map((s) => <li key={s.id}>{s.id} · {s.tool}{s.ok ? "" : " (refused)"}</li>)}</ol>
            </details>
          )}
        </div>
      )}
    </fieldset>
  );
}
