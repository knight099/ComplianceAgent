"use client";
import { useCallback, useEffect, useState } from "react";
import { Panel } from "../ui/workspace";
import { when } from "./shared";

async function api(body) {
  const res = await fetch("/api/v1/connections", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(data.error || "Request failed");
  return data;
}
const tone = { ok: "passing", failing: "critical", pending: "warning" };
const statusText = { ok: "Healthy", failing: "Failing", pending: "Waiting for first run" };

function Fields({ list, values, set, type }) {
  return list.map((f) => (
    <label key={f.name}>{f.label}{f.optional ? " (optional)" : ""}
      <input type={type} autoComplete="off" value={values[f.name] ?? ""} onChange={(e) => set({ ...values, [f.name]: e.target.value })} required={!f.optional} />
    </label>
  ));
}

function Mapping({ row, busy, run }) {
  const [text, setText] = useState("");
  return (
    <details>
      <summary>{row.mappingLabel} mapping · {row.mapped} {row.mapped === 1 ? "person" : "people"}</summary>
      <p><small>Which {row.mappingLabel} belongs to each employee ID, as reviewed JSON. People without a mapping show as unknown.</small></p>
      <form onSubmit={(e) => {
        e.preventDefault();
        let mapping;
        try { mapping = JSON.parse(text); } catch { return run(async () => { throw Error("That is not valid JSON"); }); }
        run(() => api({ op: "set_mapping", id: row.id, mapping }), () => setText(""));
      }}>
        <label>Employee ID to login
          <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={'{"EMP104": "jordan-lee"}'} required />
        </label>
        <button disabled={busy}>Save mapping</button>
      </form>
    </details>
  );
}

function Connect({ kinds, data, busy, run, title, intro, mode }) {
  const options = Object.entries(data.catalog).filter(([, c]) => kinds.includes(c.kind));
  const [provider, setProvider] = useState(options[0][0]);
  const [values, setValues] = useState({});
  const [token, setToken] = useState(mode === "token");
  const c = data.catalog[provider];
  const oauth = c.oauth && c.kind !== "hr";
  const query = new URLSearchParams({ provider, ...Object.fromEntries(c.fields.filter((f) => values[f.name]).map((f) => [f.name, values[f.name]])) });
  return (
    <Panel title={title}>
      <p>{intro}</p>
      <form onSubmit={(e) => {
        e.preventDefault();
        run(() => api({ op: "create_token", provider, fields: values }), () => setValues({}));
      }}>
        <label>System
          <select value={provider} onChange={(e) => { setProvider(e.target.value); setValues({}); }}>
            {options.map(([id, o]) => <option key={id} value={id}>{o.label}</option>)}
          </select>
        </label>
        <Fields list={c.fields} values={values} set={setValues} />
        {(token || !oauth) && <>
          <Fields list={c.tokenFields} values={values} set={setValues} />
          <Fields list={c.secrets} values={values} set={setValues} type="password" />
          <button disabled={busy || !data.vault}>Connect with {oauth ? "token" : "credentials"}</button>
        </>}
        {oauth && (
          <>
            <a className="button" href={data.vault ? "/api/v1/connections/oauth/start?" + query : undefined} aria-disabled={!data.vault}
              onClick={(e) => { if (!data.vault || c.fields.some((f) => !f.optional && !values[f.name])) { e.preventDefault(); run(async () => { throw Error(data.vault ? "Fill in the details above first" : "Set COMPLYOS_SECRET_KEY on the server first"); }); } }}>
              Sign in to connect
            </a>
            {!token && <button type="button" onClick={() => setToken(true)}>Use a token instead</button>}
          </>
        )}
        {!oauth && c.kind !== "hr" && <p><small>Sign-in is not set up for this system on this server. Set the OAuth client in the server settings, or paste a token.</small></p>}
      </form>
    </Panel>
  );
}

export default function DirectConnections() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const res = await fetch("/api/v1/connections", { cache: "no-store" });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { setData(null); setError(body.error || "Connections unavailable"); return; }
    setData(body);
  }, []);
  useEffect(() => {
    load();
    const q = new URLSearchParams(window.location.search);
    if (q.get("connected")) setNotice("Connected " + q.get("connected") + ". The first collection runs within a minute.");
    if (q.get("connect_error")) setError(q.get("connect_error"));
  }, [load]);
  async function run(work, after) {
    setBusy(true); setError(""); setNotice("");
    try { const r = await work(); after?.(r); if (r?.ok === false) setError(r.error); else if (r?.ok) setNotice(r.summary && typeof r.summary === "string" ? r.summary : "Done."); await load(); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  if (!data) return error ? <p role="alert">{error}</p> : null;
  return (
    <>
      {!data.vault && <p role="alert" data-tone="warning">Direct connections are off: set COMPLYOS_SECRET_KEY on the server (<code>openssl rand -hex 32</code>), then restart. <code>./setup.sh</code> does this for you.</p>}
      {error && <p role="alert" data-tone="critical">{error}</p>}
      {notice && <p role="status" data-tone="passing">{notice}</p>}
      <Panel title="Connected systems">
        {data.connections.length ? (
          <table>
            <thead><tr><th>System</th><th>Source</th><th>Status</th><th>Last collected</th><th></th></tr></thead>
            <tbody>
              {data.connections.map((r) => (
                <tr key={r.id}>
                  <td>{r.label}<br /><small>{r.auth === "oauth" ? "Signed in" : "Token"} · by {r.created_by}</small></td>
                  <td>{r.source}</td>
                  <td data-tone={tone[r.status]}>{statusText[r.status]}{r.last_error && <><br /><small>{r.last_error}</small></>}
                    {r.needsMapping && !r.mapped && <><br /><small>Add the {r.mappingLabel} mapping below so people can be matched.</small></>}</td>
                  <td>{when(r.last_run_at)}{r.kind !== "hr" && <><br /><small>Every {r.interval_minutes / 60} h</small></>}</td>
                  <td>
                    <button disabled={busy} onClick={() => run(() => api({ op: "run", id: r.id }))}>Run now</button>{" "}
                    <button disabled={busy} onClick={() => confirm("Remove " + r.source + "? Its stored credential is discarded.") && run(() => api({ op: "remove", id: r.id }))}>Remove</button>
                    {r.needsMapping && <Mapping row={r} busy={busy} run={run} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p><small>Nothing connected yet. Connect an HR system first, then the systems you want checked.</small></p>}
      </Panel>
      <Connect kinds={["hr"]} data={data} busy={busy} run={run} title="1. Connect your HR system" mode="token"
        intro="ComplyOS reads who has left from your HR system. Credentials are stored encrypted on this server and used only to read the employee list." />
      <Connect kinds={["leaver", "sharing"]} data={data} busy={busy} run={run} title="2. Connect a SaaS system"
        intro="Sign in, or paste a token. ComplyOS stores the credential encrypted, runs the read-only check every few hours and shows the result on People. Private databases still use a relay (below)." />
    </>
  );
}
