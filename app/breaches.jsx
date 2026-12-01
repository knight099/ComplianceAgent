"use client";
import { useCallback, useEffect, useState } from "react";
import { Panel } from "./ui/workspace";
import { formatRows } from "../lib/format-rows.mjs";

const boardTone = { "reported in time": "passing", due: "warning", overdue: "critical", "reported late": "critical" };
const when = (t) => (t ? new Date(t).toLocaleString() : "—");
const local = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);

// Personal data breach register: discovery time, the Board's 72-hour clock, notices, and the impact estimate.
export default function Breaches() {
  const [list, setList] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    fetch("/api/v1/breaches").then((r) => (r.ok ? r.json() : r.status === 403 ? [] : Promise.reject())).then(setList).catch(() => setError("Breach register unavailable."));
  }, []);
  useEffect(() => { load(); }, [load]);
  async function send(body) {
    setError("");
    const res = await fetch("/api/v1/breaches", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) return setError(out.error || "That did not work.");
    load();
  }
  return (
    <Panel title="Personal data breaches">
      <p>Record a breach as soon as it is discovered. Under the DPDP Rules the Data Protection Board needs a detailed report within 72 hours, and each affected person must be told without delay (confirm with counsel). ComplyOS runs the clock and estimates what could be affected from the evidence already collected; it does not send notices.</p>
      {error && <p role="alert">{error}</p>}
      {!list ? <p role="status">Loading…</p> : list.map((b) => (
        <details key={b.id} open={!b.closed_at}>
          <summary>
            {b.title} · discovered {when(b.discovered_at)} ·{" "}
            <span data-tone={boardTone[b.board]}>Board: {b.board}{b.board === "due" ? ` (${b.hoursLeft} h left)` : ""}</span>
            {b.closed_at ? " · closed" : ""}
          </summary>
          <p>{b.description}</p>
          <p>Board report due {when(b.deadline)} · Board told {when(b.board_notified_at)} · Data Principals told {when(b.principals_notified_at)}</p>
          {b.impact && (
            <ul>
              {b.impact.systems.map((x) => (
                <li key={x.system}>{x.system}: {x.kind === "database" ? formatRows(x.rows)
                  : x.kind === "laptop" ? (x.distinct ? Object.entries(x.distinct).map(([k, v]) => k + " " + v).join(", ") : "matches only")
                  : x.publicFilesWithPersonalData + " public files with personal data"} <small>({x.unit}; evidence {when(x.observedAt)})</small></li>
              ))}
              {b.impact.notCollected.map((s) => <li key={s} data-tone="warning">{s}: no evidence collected, impact unknown</li>)}
            </ul>
          )}
          {!b.board_notified_at && <button onClick={() => send({ op: "board_notified", id: b.id })}>Board report sent now</button>}{" "}
          {!b.principals_notified_at && <button onClick={() => send({ op: "principals_notified", id: b.id })}>Data Principals told now</button>}{" "}
          {!b.closed_at && <button onClick={() => send({ op: "close", id: b.id })}>Close</button>}
        </details>
      ))}
      <details>
        <summary>Record a breach</summary>
        <form onSubmit={(e) => { e.preventDefault(); const f = e.target.elements;
          send({ op: "record", title: f.title.value.trim(), description: f.description.value, discoveredAt: new Date(f.discovered.value).toISOString(),
            systems: f.systems.value.split(",").map((s) => s.trim()).filter(Boolean) }); e.target.reset(); }}>
          <label>Title <input name="title" required maxLength={200} /></label>{" "}
          <label>Discovered <input name="discovered" type="datetime-local" defaultValue={local()} required /></label>{" "}
          <label>Systems <input name="systems" placeholder="payroll-db, LT-104" /></label>
          <br /><label>What happened <textarea name="description" maxLength={4000} rows={3} /></label>
          <br /><button>Record breach</button>
        </form>
      </details>
    </Panel>
  );
}
