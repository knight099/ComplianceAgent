"use client";
import { useCallback, useEffect, useState } from "react";
import { Panel } from "../ui/workspace";
import { when } from "./shared";
import LaptopDeployment from "./laptop-deployment";

async function api(body) {
  const res = await fetch("/api/v1/connections", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(data.error || "Request failed");
  return data;
}
const tone = { ok: "passing", failing: "critical", pending: "warning" };
const statusText = { ok: "Working", failing: "Needs attention", pending: "Waiting for first check" };
const GROUPS = ["HR (who has left)", "Identity and code", "Cloud and files", "Databases"];

function Field({ f, values, set, secret }) {
  const value = values[f.name] ?? "";
  const change = (e) => set({ ...values, [f.name]: e.target.value });
  return (
    <label>{f.label}{f.optional ? " (optional)" : ""}
      {f.choices
        ? <select value={value || (f.optional ? "" : f.choices[0][0])} onChange={change}>{f.optional && <option value="">{f.choices[0][1]}</option>}{f.choices.slice(f.optional ? 1 : 0).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        : <input type={secret ? "password" : "text"} autoComplete="off" placeholder={f.placeholder ?? ""} value={value} onChange={change} required={!f.optional} />}
    </label>
  );
}

function Mapping({ row, busy, run }) {
  const [text, setText] = useState("");
  return (
    <details>
      <summary>Match people to {row.mappingLabel} · {row.mapped} matched</summary>
      <p><small>Paste which account belongs to each HR employee ID. You can export this from your directory or a spreadsheet. People without a match show as "unknown", never as clean.</small></p>
      <form onSubmit={(e) => {
        e.preventDefault();
        let mapping;
        try { mapping = JSON.parse(text); } catch { return run(async () => { throw Error('That is not valid JSON. Example: {"EMP104": "jordan-lee"}'); }); }
        run(() => api({ op: "set_mapping", id: row.id, mapping }), () => setText(""));
      }}>
        <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={'{"EMP104": "jordan-lee", "EMP221": "asha-rao"}'} required />
        <button disabled={busy}>Save</button>
      </form>
    </details>
  );
}

function RelayDownload({ provider, values, busy, setBusy, setError, setNotice }) {
  async function download() {
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch("/api/v1/agents/relay", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ engine: provider, name: values.name, host: values.host, port: values.port, database: values.database, user: values.user, tls: values.tls, activity: values.activity }) });
      if (!res.ok) throw Error((await res.json().catch(() => ({}))).error || "Could not build the relay");
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url; a.download = `complyos-relay-${values.name || provider}.tar.gz`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      setNotice("Relay downloaded. Copy it to a server that can reach the database, add the password to relay.env, and run: docker compose up -d");
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  return (
    <>
      <ol>
        <li>Fill in the database details above. No password: it stays with you.</li>
        <li>Download the relay. It is pre-set for this database and this ComplyOS account.</li>
        <li>On any Linux server with Docker that can reach the database: unpack it, put the password (or a reference to your vault, such as <code>aws-sm:prod/complyos#password</code>) in <code>relay.env</code>, and run <code>docker compose up -d</code>.</li>
      </ol>
      <button type="button" className="primary" disabled={busy || !values.name || !values.host || !values.database || !values.user} onClick={download}>Download the relay</button>
      <p><small>The relay only connects out to ComplyOS over HTTPS. Nothing connects in, and only names, categories and counts are sent.</small></p>
    </>
  );
}

function Connect({ data, busy, run, setBusy, setError, setNotice }) {
  const [provider, setProvider] = useState(null);
  const [values, setValues] = useState({});
  const [via, setVia] = useState("direct");
  const c = provider ? data.systems[provider] : null;
  return (
    <Panel title="Connect a system">
      <p>Pick a system. Each one needs a read-only credential that you create in that system's own console, by following the steps shown.</p>
      {GROUPS.map((g) => (
        <div key={g}>
          <h3 style={{ marginBottom: 6 }}>{g}</h3>
          <p className="chips" style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 0 }}>
            {Object.entries(data.systems).filter(([, s]) => s.group === g).map(([id, s]) => (
              <button key={id} type="button" aria-pressed={provider === id} className={provider === id ? "primary" : undefined}
                onClick={() => { setProvider(id); setValues({}); setVia("direct"); }}>{s.label}</button>
            ))}
          </p>
        </div>
      ))}
      {c && (
        <div className="card" style={{ marginTop: 12 }}>
          <h3>{c.label}</h3>
          <p><strong>What ComplyOS reads:</strong> {c.reads} Nothing is changed.</p>
          {c.kind === "database" && (
            <fieldset>
              <legend>How should ComplyOS reach this database?</legend>
              <label style={{ display: "block" }}><input type="radio" checked={via === "direct"} onChange={() => setVia("direct")} /> Directly {data.privateNetwork ? "(this ComplyOS server is inside your network)" : "(the database accepts connections from the internet)"}</label>
              <label style={{ display: "block" }}><input type="radio" checked={via === "relay"} onChange={() => setVia("relay")} /> Through a relay inside your network (recommended for internal databases; the password never leaves your network)</label>
              {via === "direct" && !data.privateNetwork && (
                <p><small>Allow ComplyOS through the database firewall{data.egress.length ? <> from <strong>{data.egress.join(", ")}</strong></> : ""}. Private addresses are refused; use a relay for those.</small></p>
              )}
            </fieldset>
          )}
          {c.steps && <><p><strong>Create the credential</strong></p><ol>{c.steps.map((s, i) => <li key={i}>{s}</li>)}</ol></>}
          {c.login && <><p><strong>Create a read-only login</strong> (your database administrator runs this):</p><pre style={{ whiteSpace: "pre-wrap" }}><code>{c.login}</code></pre></>}
          {c.note && <p><small>{c.note}</small></p>}
          {c.activity && (
            <details>
              <summary><strong>Optional: {c.activity.label.toLowerCase()}</strong> (set Activity checks to On below)</summary>
              <ol>{c.activity.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
              <p><small>Results appear under Data leaving. Counts per person, device, file or table only; contents are never read.</small></p>
            </details>
          )}
          {(c.kind !== "database" || via === "direct") ? (
            <>
              <form onSubmit={(e) => {
                e.preventDefault();
                run(() => api({ op: "create", provider, fields: values }), (r) => { setValues({}); if (r.firstRun?.ok) setProvider(null); });
              }}>
                {c.fields.map((f) => <Field key={f.name} f={f} values={values} set={setValues} />)}
                {c.secrets.map((f) => <Field key={f.name} f={f} values={values} set={setValues} secret />)}
                <button className="primary" disabled={busy || !data.vault}>{busy ? "Connecting and checking…" : "Connect and run the first check"}</button>
              </form>
              <p><small>The credential is encrypted on the ComplyOS server and never shown again. Remove the connection at any time to discard it.</small></p>
            </>
          ) : (
            <>
              <form onSubmit={(e) => e.preventDefault()}>
                {c.fields.map((f) => <Field key={f.name} f={f} values={values} set={setValues} />)}
              </form>
              <RelayDownload provider={provider} values={values} busy={busy} setBusy={setBusy} setError={setError} setNotice={setNotice} />
            </>
          )}
        </div>
      )}
    </Panel>
  );
}

function Checklist({ data, laptops }) {
  const has = (group) => data.connections.some((r) => r.group === group && r.status === "ok");
  const items = [
    ["Connect your HR system", has("HR (who has left)"), "so ComplyOS knows who has left"],
    ["Connect identity and code (Entra ID, Okta, GitHub)", has("Identity and code"), "accounts people can still sign in to"],
    ["Connect Microsoft 365", has("Cloud and files"), "files shared with anyone"],
    ["Connect your databases", has("Databases") || data.connections.some((r) => r.group === "Databases"), "who can read payroll and customer data"],
    ["Deploy the laptop agent", laptops > 0, "encryption on every laptop"],
  ];
  const done = items.filter((i) => i[1]).length;
  return (
    <Panel title={`Get started · ${done} of ${items.length} done`}>
      <ol>
        {items.map(([t, ok, why]) => <li key={t} data-tone={ok ? "passing" : undefined}>{ok ? "✓ " : ""}<strong>{t}</strong> <small>({why})</small></li>)}
      </ol>
      <p><small>Then open Audit to approve your audit plan. Every connection is read-only; nothing in your systems is changed without two people approving it.</small></p>
    </Panel>
  );
}

export default function DirectConnections() {
  const [data, setData] = useState(null);
  const [laptops, setLaptops] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const res = await fetch("/api/v1/connections", { cache: "no-store" });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { setData(null); setError(body.error || "Connections unavailable"); return; }
    setData(body);
  }, []);
  useEffect(() => { load(); }, [load]);
  async function run(work, after) {
    setBusy(true); setError(""); setNotice("");
    try {
      const r = await work();
      after?.(r);
      const result = r?.firstRun ?? r;
      if (result?.ok === false) setError((r?.firstRun ? "Connected, but the first check did not work: " : "") + result.error);
      else if (result?.ok) setNotice(r?.firstRun ? "Connected. First check: " + (typeof result.summary === "string" ? result.summary : "done") : typeof result.summary === "string" ? result.summary : "Done.");
      await load();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  if (!data) return error ? <p role="alert">{error}</p> : null;
  return (
    <>
      {!data.vault && <p role="alert" data-tone="warning">This server cannot store credentials yet (COMPLYOS_SECRET_KEY is not set). Ask the person who runs ComplyOS; relays and the laptop agent still work.</p>}
      <Checklist data={data} laptops={laptops} />
      {error && <p role="alert" data-tone="critical">{error}</p>}
      {notice && <p role="status" data-tone="passing">{notice}</p>}
      <Connect data={data} busy={busy} run={run} setBusy={setBusy} setError={setError} setNotice={setNotice} />
      <Panel title="Connected systems">
        {data.connections.length ? (
          <table>
            <thead><tr><th>System</th><th>Status</th><th>Last checked</th><th></th></tr></thead>
            <tbody>
              {data.connections.map((r) => (
                <tr key={r.id}>
                  <td>{r.label}<br /><small>{r.source} · added by {r.created_by}</small></td>
                  <td data-tone={tone[r.status]}>{statusText[r.status]}{r.last_error && <><br /><small>{r.last_error}</small></>}
                    {r.mappingLabel && !r.mapped && <><br /><small>Match people to accounts below so leavers can be found.</small></>}</td>
                  <td>{when(r.last_run_at)}{r.kind !== "hr" && <><br /><small>Every {r.interval_minutes / 60} h</small></>}</td>
                  <td>
                    <button disabled={busy} onClick={() => run(() => api({ op: "run", id: r.id }))}>Check now</button>{" "}
                    <button disabled={busy} onClick={() => confirm("Remove " + r.source + "? Its stored credential is deleted.") && run(() => api({ op: "remove", id: r.id }))}>Remove</button>
                    {r.mappingLabel && <Mapping row={r} busy={busy} run={run} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p><small>Nothing connected yet. Start with your HR system.</small></p>}
      </Panel>
      <LaptopDeployment onCount={setLaptops} />
    </>
  );
}
