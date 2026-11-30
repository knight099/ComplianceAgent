"use client";
import { useEffect, useState } from "react";
import { Panel } from "./ui/workspace";

export default function AiActivity() {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    fetch("/api/v1/ai-activity?limit=25")
      .then((r) => (r.ok ? r.json() : []))
      .then(setRows)
      .catch(() => setRows([]));
  }, []);
  return (
    <Panel title="AI activity log">
      <p>Every AI request in this organization. Prompts, replies and keys are not stored.</p>
      {!rows ? <p>Loading…</p> : !rows.length ? <p>No AI activity yet.</p> : (
        <table>
          <thead><tr><th>When</th><th>Who</th><th>What</th><th>Model</th><th>Result</th><th>Time</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td>{new Date(r.recorded_at).toLocaleString()}</td>
                <td>{r.actor}</td>
                <td>{r.operation}</td>
                <td>{r.mode === "model" ? (r.provider ?? "") + " " + (r.model ?? "") : r.mode}</td>
                <td>{r.outcome}</td>
                <td>{r.latency_ms} ms</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}
