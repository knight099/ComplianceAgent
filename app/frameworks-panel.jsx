"use client";
import { useCallback, useEffect, useState } from "react";
import { Panel } from "./ui/workspace";

const tone = { supported: "passing", gap: "critical", "not assessed": "warning" };

export default function FrameworksPanel() {
  const [data, setData] = useState(null);
  const [selected, setSelected] = useState("soc2");
  const [message, setMessage] = useState("");
  const load = useCallback(() => {
    fetch("/api/v1/frameworks").then((r) => (r.ok ? r.json() : null)).then(setData).catch(() => setData(null));
  }, []);
  useEffect(() => { load(); }, [load]);
  async function upload(file) {
    if (!file) return;
    setMessage("");
    try {
      const framework = JSON.parse(await file.text());
      const res = await fetch("/api/v1/frameworks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "save", framework }) });
      const body = await res.json();
      if (!res.ok) throw Error(body.error);
      setMessage(`Saved ${body.id} with ${body.controls} controls.`);
      setSelected(body.id);
      load();
    } catch (e) {
      setMessage(e.message || "Could not read the file");
    }
  }
  if (!data) return <Panel title="Framework coverage"><p>Loading…</p></Panel>;
  const f = data.frameworks.find((x) => x.id === selected) ?? data.frameworks[0];
  return (
    <Panel title="Framework coverage">
      <p>Which controls the current evidence supports. Built-in mappings are suggestions; confirm them with your auditor.</p>
      <p>
        {data.frameworks.map((x) => (
          <button key={x.id} aria-pressed={x.id === f.id} onClick={() => setSelected(x.id)} style={{ fontWeight: x.id === f.id ? 700 : 400 }}>
            {x.name} · <span data-tone="passing">{x.summary.supported}</span>/<span data-tone="critical">{x.summary.gaps}</span>/<span data-tone="warning">{x.summary.notAssessed}</span>
          </button>
        ))}
      </p>
      <p><strong>{f.name}</strong> {f.version} · {f.summary.supported} supported · {f.summary.gaps} with gaps · {f.summary.notAssessed} not assessed{f.builtIn ? "" : " · uploaded by " + f.uploaded_by}</p>
      {f.note && <p><small>{f.note}</small></p>}
      <table>
        <thead><tr><th>Control</th><th>Status</th><th>Evidence</th></tr></thead>
        <tbody>
          {f.controls.map((ctl) => (
            <tr key={ctl.id}>
              <td><strong>{ctl.id}</strong> {ctl.title}</td>
              <td data-tone={tone[ctl.status]}>{ctl.status}</td>
              <td><ul>{ctl.evidence.map((e) => <li key={e.signal}><span data-tone={tone[e.status]}>{e.status}</span>: {e.label}. <small>{e.detail}</small></li>)}</ul></td>
            </tr>
          ))}
        </tbody>
      </table>
      {data.canEdit && (
        <details>
          <summary>Add your own framework (for example RBI directions or an internal standard)</summary>
          <p>Upload a JSON file with an id, name, version and controls; each control lists the evidence signals it relies on. Start from <code>docs/frameworks/rbi-template.json</code>.</p>
          <input type="file" accept="application/json" onChange={(e) => upload(e.target.files[0])} />
          {!f.builtIn && <button onClick={() => confirm("Remove " + f.name + "?") && fetch("/api/v1/frameworks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "remove", id: f.id }) }).then(() => { setSelected("soc2"); load(); })}>Remove this framework</button>}
          {message && <p role="status">{message}</p>}
        </details>
      )}
    </Panel>
  );
}
