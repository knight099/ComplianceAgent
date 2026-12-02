"use client";
import { useEffect, useRef, useState } from "react";
import styles from "./laptop.module.css";

const secrets = new Set(["private key", "AWS access key", "GitHub token", "Slack token", "API key or password in code"]);
const command = "scripts/demo/laptop-scan.sh ~/Documents/some-folder";
const label = { waiting: "Waiting for the agent", scanning: "Scanning now", done: "Scan complete" };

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

  async function reset() {
    await fetch("/api/demo/laptop", { method: "POST", body: JSON.stringify({ reset: true }) });
  }

  const s = view?.progress?.stats ?? {};
  const totals = Object.entries(view?.progress?.totals ?? {}).sort((a, b) => b[1] - a[1]);
  const top = Math.max(1, ...totals.map(([, n]) => n));
  const status = view?.status ?? "waiting";
  const clean = s.clean ?? Math.max(0, (s.inspected ?? 0) - (s.with_findings ?? 0) - (s.duplicates ?? 0));
  const notInspected = Math.max(0, (s.files_seen ?? 0) - (s.inspected ?? 0));

  return (
    <main className={styles.live}>
      <p className={styles.eyebrow}>Endpoint agent · real laptop</p>
      <h1>Live laptop scan</h1>
      <p className={styles.lede}>
        The agent runs on this laptop, reads the folders IT approved and reports to this dashboard as it goes.
        It sends file names, types and the <em>categories</em> of personal data found. File contents and the matched values never leave the laptop.
      </p>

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

      <section className={styles.counters} aria-label="Scan progress">
        <div><strong>{s.files_seen ?? 0}</strong><span>files read</span></div>
        <div data-tone={s.with_findings ? "critical" : undefined}><strong>{s.with_findings ?? 0}</strong><span>with personal data or secrets</span></div>
        <div><strong>{clean}</strong><span>clean</span></div>
        <div data-tone={notInspected ? "warning" : undefined}><strong>{notInspected}</strong><span>not inspected</span></div>
      </section>

      {totals.length > 0 && (
        <section className={styles.panel}>
          <h2>Found so far</h2>
          <ul className={styles.cats}>
            {totals.map(([k, n]) => (
              <li key={k} data-tone={secrets.has(k) ? "critical" : "warning"}>
                <span>{k}</span>
                <i style={{ width: Math.max(4, (n / top) * 100) + "%" }} />
                <b>{n}</b>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={styles.panel}>
        <h2>Files, as they are parsed</h2>
        {rows.length === 0 ? <p className={styles.muted}>No files yet.</p> : (
          <table>
            <thead><tr><th>File</th><th>Type</th><th>Result</th><th>Found</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.seq} data-status={r.status}>
                  <td className={styles.path}>{r.file}</td>
                  <td>{r.kind}</td>
                  <td>{r.status === "findings" ? "Needs review" : r.status === "not inspected" ? "Not inspected" + (r.reason ? " (" + r.reason + ")" : "") : r.status === "duplicate" ? "Duplicate" : "Clean"}</td>
                  <td>
                    {Object.entries(r.categories).map(([k, n]) => (
                      <span key={k} className={styles.chip} data-tone={secrets.has(k) ? "critical" : "warning"}>{k} ×{n}</span>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </main>
  );
}
