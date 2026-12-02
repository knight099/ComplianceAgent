"use client";
import { useEffect, useRef, useState } from "react";
import styles from "./laptop.module.css";
import { auditFile, canOpen, personById, systems } from "../../../../lib/demo-laptop-policy.mjs";

const secrets = new Set(["private key", "AWS access key", "GitHub token", "Slack token", "API key or password in code"]);
const command = "scripts/demo/laptop-scan.sh ~/Documents/some-folder";
const label = { waiting: "Waiting for the agent", scanning: "Scanning now", done: "Scan complete" };
const verdictText = { violation: "Breaks the policy", "no-access": "No access to source", allowed: "Allowed", clean: "Clean", "not inspected": "Not inspected" };

export default function LiveLaptop() {
  const [view, setView] = useState(null);
  const [rows, setRows] = useState([]);
  const [lost, setLost] = useState(false);
  const cursor = useRef({ run: -1, seq: 0 });

  useEffect(() => {
    let stop = false;
    async function poll() {
      try {
        const r = await fetch("/api/demo/laptop?after=" + cursor.current.seq, { cache: "no-store" });
        if (!r.ok) throw new Error();
        const v = await r.json();
        if (stop) return;
        if (v.run !== cursor.current.run) { cursor.current = { run: v.run, seq: 0 }; setRows([]); }
        const files = v.events.filter((e) => e.type === "file");
        cursor.current.seq = v.seq;
        if (files.length) setRows((old) => [...files.reverse(), ...old].slice(0, 400));
        setView(v);
        setLost(false);
      } catch {
        if (!stop) setLost(true);
      }
    }
    poll();
    const id = setInterval(poll, 700);
    return () => { stop = true; clearInterval(id); };
  }, []);

  const [picking, setPicking] = useState(false);
  const [note, setNote] = useState("");
  async function choose() {
    setPicking(true);
    setNote("Choose a folder in the window that opened on this laptop…");
    try {
      const r = await fetch("/api/demo/laptop/scan", { method: "POST" });
      const v = await r.json().catch(() => ({}));
      setNote(v.started ? "Scanning “" + v.folder + "”" : v.cancelled ? "" : v.error ?? "Could not start the scan.");
    } catch {
      setNote("Could not start the scan.");
    }
    setPicking(false);
  }
  async function stop() {
    await fetch("/api/demo/laptop/scan", { method: "DELETE" });
  }

  const [policyView, setPolicyView] = useState(null);
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(6);
  const [sideOpen, setSideOpen] = useState(true);
  useEffect(() => {
    let saved = null;
    try { saved = localStorage.getItem("complyos-laptop-policy-open"); } catch {}
    setSideOpen(saved ? saved === "1" : !window.matchMedia("(max-width: 1000px)").matches);
  }, []);
  function toggleSide() {
    setSideOpen((open) => {
      try { localStorage.setItem("complyos-laptop-policy-open", open ? "0" : "1"); } catch {}
      return !open;
    });
  }
  useEffect(() => { setPage(1); }, [policyView?.person, policyView?.policy?.name, view?.run]);
  const [policyNote, setPolicyNote] = useState("");
  useEffect(() => {
    fetch("/api/demo/laptop/policy", { cache: "no-store" }).then((r) => r.json()).then(setPolicyView).catch(() => {});
  }, []);
  async function policyCall(init, busyNote) {
    setPolicyNote(busyNote);
    try {
      const r = await fetch("/api/demo/laptop/policy", { method: "POST", ...init });
      const v = await r.json().catch(() => ({}));
      if (!r.ok) { setPolicyNote(v.error ?? "Could not read the policy."); return; }
      setPolicyView(v);
      setPolicyNote("");
    } catch {
      setPolicyNote("Could not reach the dashboard.");
    }
  }
  const json = (body) => ({ headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const uploadPolicy = (file) => file && policyCall({ headers: { "Content-Type": "application/octet-stream", "x-file-name": encodeURIComponent(file.name) }, body: file }, "Reading " + file.name + "…");

  async function reset() {
    await fetch("/api/demo/laptop", { method: "POST", body: JSON.stringify({ reset: true }) });
  }

  const s = view?.progress?.stats ?? {};
  const totals = Object.entries(view?.progress?.totals ?? {}).sort((a, b) => b[1] - a[1]);
  const top = Math.max(1, ...totals.map(([, n]) => n));
  const status = view?.status ?? "waiting";
  const clean = s.clean ?? Math.max(0, (s.inspected ?? 0) - (s.with_findings ?? 0) - (s.duplicates ?? 0));
  const notInspected = Math.max(0, (s.files_seen ?? 0) - (s.inspected ?? 0));
  const policy = policyView?.policy ?? null;
  const person = personById(policyView?.person);
  const audited = rows.map((r) => ({ ...r, audit: auditFile(r, person, policy) }));
  const breaches = audited.filter((r) => r.audit.verdict === "no-access" || r.audit.verdict === "violation")
    .sort((a, b) => (a.audit.verdict === "no-access" ? 0 : 1) - (b.audit.verdict === "no-access" ? 0 : 1));
  const noAccess = audited.filter((r) => r.audit.verdict === "no-access").length;
  const pages = Math.max(1, Math.ceil(breaches.length / perPage));
  const current = Math.min(page, pages);
  const shown = breaches.slice((current - 1) * perPage, current * perPage);
  const fileName = (f) => f.replace(/^folder-\d+\//, "");

  return (
    <main className={styles.live}>
      <header className={styles.head}>
        <div>
          <p className={styles.eyebrow}>Endpoint agent · real laptop</p>
          <h1>Live laptop scan</h1>
          <p className={styles.lede}>
            The agent runs on this laptop, reads the folders IT approved and reports to this dashboard as it goes.
            It sends file names, types and the <em>categories</em> of personal data found. File contents and the matched values never leave the laptop.
          </p>
        </div>
      </header>

      <div className={styles.layout} data-side={sideOpen ? "open" : "closed"}>
        <div className={styles.main}>
          <section className={styles.bar} data-status={status} aria-live="polite">
            <span className={styles.pulse} aria-hidden="true" />
            <strong>{label[status]}</strong>
            {view?.device && <span>Device: {view.device}</span>}
            {lost && <span data-tone="warning">Dashboard cannot be reached</span>}
            {status === "done" && view.events?.some((e) => e.partial) && <span data-tone="warning">Stopped at a limit</span>}
            {note && <span>{note}</span>}
            <button type="button" onClick={choose} disabled={picking || status === "scanning"}>Choose a folder to scan…</button>
            {status === "scanning" && <button type="button" onClick={stop}>Stop</button>}
            <button type="button" onClick={reset}>Clear</button>
          </section>

          {status === "waiting" && (
            <section className={styles.how}>
              <p>Press <strong>Choose a folder to scan…</strong> and pick the folder you will show. Or start the agent from a terminal:</p>
              <pre>{command}</pre>
            </section>
          )}

          <section className={styles.panel}>
            <div className={styles.who}>
              <h2>Whose laptop</h2>
              <select value={person.id} onChange={(e) => policyCall(json({ person: e.target.value }), "")} aria-label="Laptop user">
                {(policyView?.people ?? [person]).map((p) => <option key={p.id} value={p.id}>{p.name} · {p.title}</option>)}
              </select>
              <span className={styles.muted}>Entra ID groups: {person.roles.join(", ")}</span>
            </div>
            <ul className={styles.access}>
              {Object.entries(systems).map(([id, sys]) => (
                <li key={id} data-ok={canOpen(person, id)}><span aria-hidden="true">{canOpen(person, id) ? "✓" : "✕"}</span>{sys.name}<small>{canOpen(person, id) ? "access" : "no access"}</small></li>
              ))}
            </ul>
          </section>

          <section className={styles.counters} aria-label="Scan progress">
            <div><strong>{s.files_seen ?? 0}</strong><span>files read</span></div>
            <div data-tone={s.with_findings ? "critical" : undefined}><strong>{s.with_findings ?? 0}</strong><span>with personal data or secrets</span></div>
            <div><strong>{clean}</strong><span>clean</span></div>
            <div data-tone={notInspected ? "warning" : undefined}><strong>{notInspected}</strong><span>not inspected</span></div>
            {policy && <div data-tone={breaches.length ? "critical" : undefined}><strong>{breaches.length}</strong><span>break the policy</span></div>}
            {policy && <div data-tone={noAccess ? "critical" : undefined}><strong>{noAccess}</strong><span>from systems {person.name.split(" ")[0]} cannot access</span></div>}
          </section>

          <div className={styles.twin}>
            <section className={styles.panel}>
              <h2>Found so far</h2>
              {totals.length === 0 ? <p className={styles.muted}>Nothing yet.</p> : (
                <ul className={styles.cats}>
                  {totals.map(([k, n]) => (
                    <li key={k} data-tone={secrets.has(k) ? "critical" : "warning"}>
                      <span>{k}</span>
                      <i style={{ width: Math.max(4, (n / top) * 100) + "%" }} />
                      <b>{n}</b>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className={styles.panel}>
              <h2>Files, as they are parsed <span className={styles.muted}>({rows.length})</span></h2>
              {rows.length === 0 ? <p className={styles.muted}>No files yet.</p> : (
                <div className={styles.scroll}>
                  <table>
                    <thead><tr><th>File</th><th>Type</th><th>Result</th><th>Found</th>{policy && <th>Policy and access</th>}</tr></thead>
                    <tbody>
                      {audited.map((r) => (
                        <tr key={r.seq} data-status={r.status}>
                          <td className={styles.path}>{fileName(r.file)}</td>
                          <td>{r.kind}</td>
                          <td>{r.status === "findings" ? "Needs review" : r.status === "not inspected" ? "Not inspected" + (r.reason ? " (" + r.reason + ")" : "") : r.status === "duplicate" ? "Duplicate" : "Clean"}</td>
                          <td>
                            {Object.entries(r.categories).map(([k, n]) => (
                              <span key={k} className={styles.chip} data-tone={secrets.has(k) ? "critical" : "warning"}>{k} ×{n}</span>
                            ))}
                          </td>
                          {policy && <td data-verdict={r.audit.verdict}>{verdictText[r.audit.verdict]}{r.audit.reasons.length > 0 && <small> · {r.audit.reasons.length} rule{r.audit.reasons.length > 1 ? "s" : ""}</small>}</td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          {policy && (
            <section className={styles.panel}>
              <div className={styles.auditHead}>
                <h2>Audit: {person.name}'s laptop against {policy.name}</h2>
                {breaches.length > 0 && (
                  <label className={styles.muted}>Per page{" "}
                    <select value={perPage} onChange={(e) => { setPerPage(Number(e.target.value)); setPage(1); }}>
                      {[4, 6, 10, 20].map((n) => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </label>
                )}
              </div>
              {breaches.length === 0 ? <p className={styles.muted}>{rows.length ? "No file breaks the policy for " + person.name + "." : "Scan a folder to audit it."}</p> : (
                <>
                  <ul className={styles.breaches}>
                    {shown.map((r) => (
                      <li key={r.seq} data-verdict={r.audit.verdict}>
                        <div className={styles.path}>{fileName(r.file)}</div>
                        <div className={styles.muted}>Source: {r.audit.source ?? "not mapped"}{r.audit.access === false ? " · " + person.name + " has no access" : r.audit.access ? " · has access" : ""}</div>
                        <ul>
                          {r.audit.reasons.map((why, i) => (
                            <li key={i}><b>{why.kind === "no-access" ? "Found on this laptop without access" : "Policy"}</b>: {why.text}<q>{why.rule.quote}</q><small>{why.rule.file}, line {why.rule.line}</small></li>
                          ))}
                        </ul>
                      </li>
                    ))}
                  </ul>
                  <nav className={styles.pager} aria-label="Audit pages">
                    <span className={styles.muted}>{(current - 1) * perPage + 1}–{Math.min(current * perPage, breaches.length)} of {breaches.length}</span>
                    <button type="button" onClick={() => setPage(current - 1)} disabled={current === 1}>‹ Previous</button>
                    {Array.from({ length: pages }, (_, i) => i + 1).map((n) => (
                      <button key={n} type="button" aria-current={n === current ? "page" : undefined} onClick={() => setPage(n)}>{n}</button>
                    ))}
                    <button type="button" onClick={() => setPage(current + 1)} disabled={current === pages}>Next ›</button>
                  </nav>
                </>
              )}
            </section>
          )}
        </div>

        <aside className={styles.side} aria-label="Company policy">
          <button type="button" className={styles.sideToggle} onClick={toggleSide} aria-expanded={sideOpen} aria-controls="policy-panel">
            <span aria-hidden="true"><i className={styles.wide}>{sideOpen ? "›" : "‹"}</i><i className={styles.narrow}>{sideOpen ? "▾" : "▸"}</i></span>
            <span>Company policy</span>
            {policy && <small>{policy.rules.length} rules</small>}
          </button>
          <div id="policy-panel" className={styles.sideBody} hidden={!sideOpen}>
            {policy ? (
              <>
                <p className={styles.muted}><strong>{policy.name}</strong>: {policy.rules.length} rules. Each quotes the policy line it comes from.</p>
                <ol className={styles.rules}>
                  {policy.rules.map((r) => (
                    <li key={r.id + r.line}><b>{r.text}</b>{r.categories?.length ? <span> · {r.categories.join(", ")}</span> : null}<q>{r.quote}</q><small>line {r.line}</small></li>
                  ))}
                </ol>
                {policy.notCovered.length > 0 && <p className={styles.muted}>Not covered by this policy: {policy.notCovered.join(", ")}.</p>}
              </>
            ) : (
              <p className={styles.muted}>Upload the data-handling policy. Word, PDF, text or any other file: the agent's own readers extract the text, and each rule is quoted from the document.</p>
            )}
            <div className={styles.actions}>
              <label className={styles.upload}>Upload policy…<input type="file" onChange={(e) => { uploadPolicy(e.target.files?.[0]); e.target.value = ""; }} /></label>
              <button type="button" onClick={() => policyCall(json({ sample: true }), "Reading the sample policy…")}>Use the sample policy</button>
              {policy && <button type="button" onClick={() => policyCall(json({ clear: true }), "")}>Remove</button>}
            </div>
            {policyNote && <p className={styles.muted} aria-live="polite">{policyNote}</p>}
          </div>
        </aside>
      </div>
    </main>
  );
}
