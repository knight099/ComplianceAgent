"use client";
// The presentation's six steps, run live on this laptop: upload the real policy, approve the plan,
// scan a real folder, review the findings, fix them with two-person approval and a re-check, report.
import { useCallback, useEffect, useRef, useState } from "react";
import { demoLink, demoSteps } from "../screens";
import { auditFile, canOpen, personById, systems } from "../../../../lib/demo-laptop-policy.mjs";
import styles from "../../audit.module.css";
import ls from "../laptop/laptop.module.css";

const secrets = new Set(["private key", "AWS access key", "GitHub token", "Slack token", "API key or password in code"]);
const verdictText = { violation: "Breaks the policy", "no-access": "No access to source", allowed: "Allowed", clean: "Clean", "not inspected": "Not inspected" };
const statusText = { requested: "Waiting for approval", approved: "Approved, ready to carry out", executed: "Quarantined, waiting for re-check", verified: "Fixed and confirmed", accepted: "Exception recorded", failed: "Still on the laptop" };
const when = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "");
const titles = {
  overview: "Can we prove this laptop follows our data policy?",
  policies: "Step 1 · Company policy",
  plan: "Step 2 · The audit plan",
  audit: "Step 3 · Scan the laptop",
  findings: "Step 4 · What we found",
  fix: "Step 5 · Fix it and prove it",
  report: "Step 6 · Audit report",
};

async function post(url, body, headers = { "Content-Type": "application/json" }) {
  const r = await fetch(url, { method: "POST", headers, body: typeof body === "string" || body instanceof Blob ? body : JSON.stringify(body) });
  const v = await r.json().catch(() => ({}));
  if (!r.ok) throw Error(v.error || "Something went wrong. Try again.");
  return v;
}

// Follows the agent's live stream (files as they are parsed).
function useScan(active) {
  const [view, setView] = useState(null);
  const [rows, setRows] = useState([]);
  const cursor = useRef({ run: -1, seq: 0 });
  useEffect(() => {
    if (!active) return;
    let stop = false;
    async function poll() {
      try {
        const r = await fetch("/api/demo/laptop?after=" + cursor.current.seq, { cache: "no-store" });
        const v = await r.json();
        if (stop) return;
        if (v.run !== cursor.current.run) { cursor.current = { run: v.run, seq: 0 }; setRows([]); }
        const files = v.events.filter((e) => e.type === "file");
        cursor.current.seq = v.seq;
        if (files.length) setRows((old) => [...files.reverse(), ...old].slice(0, 1000));
        setView(v);
      } catch {}
    }
    poll();
    const id = setInterval(poll, 700);
    return () => { stop = true; clearInterval(id); };
  }, [active]);
  return { view, rows };
}

function Stepper({ screen }) {
  const index = demoSteps.findIndex(([id]) => id === screen);
  return (
    <ol className={styles.stepper} aria-label="Audit steps">
      {demoSteps.map(([id, label], i) => (
        <li key={id} data-state={i < index ? "done" : i === index ? "current" : "todo"} aria-current={i === index ? "step" : undefined}>
          <a href={demoLink(id)}><span>{i + 1}</span>{label}</a>
        </li>
      ))}
    </ol>
  );
}

const Intro = ({ what, why }) => (
  <div className={styles.intro}>
    <p><strong>What happens here:</strong> {what}</p>
    {why && <p><strong>Why it matters:</strong> {why}</p>}
  </div>
);

function NotYet({ live }) {
  const label = demoSteps.find(([id]) => id === live.step)?.[1] ?? "Start";
  return (
    <div className={styles.card}>
      <p>This step opens once the earlier steps are done.</p>
      <a className={styles.primary} href={demoLink(live.step)}>Continue with “{label}” →</a>
    </div>
  );
}

function Pager({ total, page, setPage, perPage }) {
  const pages = Math.max(1, Math.ceil(total / perPage));
  if (pages < 2) return null;
  return (
    <nav className={ls.pager} aria-label="Pages">
      <span className={ls.muted}>{(page - 1) * perPage + 1}–{Math.min(page * perPage, total)} of {total}</span>
      <button type="button" onClick={() => setPage(page - 1)} disabled={page === 1}>‹ Previous</button>
      {Array.from({ length: pages }, (_, i) => i + 1).map((n) => (
        <button key={n} type="button" aria-current={n === page ? "page" : undefined} onClick={() => setPage(n)}>{n}</button>
      ))}
      <button type="button" onClick={() => setPage(page + 1)} disabled={page === pages}>Next ›</button>
    </nav>
  );
}

function Reasons({ reasons }) {
  return (
    <ul>
      {reasons.map((why, i) => (
        <li key={i}><b>{why.kind === "no-access" ? "Found on this laptop without access" : "Policy"}</b>: {why.text}<q>{why.rule?.quote ?? why.quote}</q><small>{why.rule ? `${why.rule.file}, line ${why.rule.line}` : `line ${why.line}`}</small></li>
      ))}
    </ul>
  );
}

function Access({ person }) {
  return (
    <ul className={ls.access}>
      {Object.entries(systems).map(([id, sys]) => (
        <li key={id} data-ok={canOpen(person, id)}><span aria-hidden="true">{canOpen(person, id) ? "✓" : "✕"}</span>{sys.name}<small>{canOpen(person, id) ? "access" : "no access"}</small></li>
      ))}
    </ul>
  );
}

// ---------- Start ----------
function Start({ live, act, busy }) {
  return (
    <>
      <Intro what="One audit of a real laptop, start to finish. Nothing here is pre-recorded: the policy, the scan, the fixes and the report all happen now, on this computer."
        why="Most companies find out whether they follow their own data rules once a year, from spreadsheets. Here the laptop itself is the evidence." />
      <div className={styles.card}>
        <h2>The audit in six steps</h2>
        <ol className={styles.plainList}>
          <li>Upload the company's data-handling policy.</li>
          <li>ComplyOS turns it into checks, quoting each rule. A person approves the plan.</li>
          <li>The agent scans a folder on this laptop, file by file.</li>
          <li>Each file is judged against the policy and the laptop user's access.</li>
          <li>Two people approve each fix; the file is quarantined; a re-scan proves it.</li>
          <li>The report shows what was checked, found, fixed and proven.</li>
        </ol>
        <p className={styles.actions}>
          <a className={styles.primary} href={demoLink(live.step)}>{live.policy ? "Continue →" : "Start the audit →"}</a>
          {(live.policy || live.baseline) && <button disabled={busy} onClick={() => act({ action: "reset" }, "policies")}>Start over</button>}
        </p>
        {live.findings.some((f) => f.fix?.movedTo) && <p className={styles.note}>Start over also puts every quarantined file back where it was.</p>}
      </div>
    </>
  );
}

// ---------- 1 · Policy ----------
function Policies({ live, refresh, setError }) {
  const [note, setNote] = useState("");
  async function send(body, headers, busyNote) {
    setNote(busyNote); setError("");
    try { await post("/api/demo/laptop/policy", body, headers); await refresh(); setNote(""); }
    catch (e) { setNote(""); setError(e.message); }
  }
  const upload = (file) => file && send(file, { "Content-Type": "application/octet-stream", "x-file-name": encodeURIComponent(file.name) }, "Reading " + file.name + "…");
  const policy = live.policy;
  return (
    <>
      <Intro what="Upload the company's data-handling policy: Word, PDF, text, any file. The laptop agent's own readers extract the text, and every rule is quoted from the document."
        why="The audit checks the company's own written rules, not a generic list. Every finding can be traced back to a sentence in this document." />
      <div className={styles.card}>
        <div className={ls.actions}>
          <label className={ls.upload}>Upload the policy…<input type="file" onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ""; }} /></label>
          <button type="button" onClick={() => send({ sample: true }, undefined, "Reading the sample policy…")}>Use the sample policy</button>
        </div>
        {note && <p className={styles.note} aria-live="polite">{note}</p>}
        {policy && (
          <>
            <h2 style={{ marginTop: 18 }}>{policy.name}: {policy.rules.length} rules</h2>
            <ol className={ls.rules}>
              {policy.rules.map((r) => (
                <li key={r.id + r.line}><b>{r.text}</b>{r.categories?.length ? <span> · {r.categories.join(", ")}</span> : null}<q>{r.quote}</q><small>line {r.line}</small></li>
              ))}
            </ol>
            {policy.notCovered.length > 0 && <p className={styles.note}>Not covered by this policy: {policy.notCovered.join(", ")}.</p>}
            {policy.unmatched.length > 0 && <p className={styles.note}>{policy.unmatched.length} line{policy.unmatched.length > 1 ? "s" : ""} did not become a rule (titles, introductions).</p>}
            <p className={styles.actions}><a className={styles.primary} href={demoLink("plan")}>Build the audit plan →</a></p>
          </>
        )}
      </div>
    </>
  );
}

// ---------- 2 · Plan ----------
function Plan({ live, act, busy, refresh, setError }) {
  if (!live.policy) return <NotYet live={live} />;
  const person = personById(live.person);
  async function choose(id) {
    try { await post("/api/demo/laptop/policy", { person: id }); await refresh(); } catch (e) { setError(e.message); }
  }
  return (
    <>
      <Intro what={`Each rule in ${live.policy.name} becomes a check, with the evidence it needs. Choose whose laptop this is, then a person approves the plan.`}
        why="Nothing is checked until a person agrees what will be looked at. The checks quote the policy, so the scope is clear to everyone." />
      <div className={styles.card}>
        <h2>{live.checks.length} checks</h2>
        <div className={ls.scroll}>
          <table className={styles.table}>
            <thead><tr><th>#</th><th>Check</th><th>From the policy</th><th>Evidence</th></tr></thead>
            <tbody>
              {live.checks.map((c, i) => (
                <tr key={c.id}>
                  <td>{i + 1}</td>
                  <td><b>{c.title}</b>{c.categories.length ? <div className={styles.note}>{c.categories.join(", ")}</div> : null}</td>
                  <td><q>{c.quote}</q><div className={styles.note}>line {c.line}</div></td>
                  <td>{c.evidence.map((e) => <div key={e} className={styles.note}>{e}</div>)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className={styles.card}>
        <div className={ls.who}>
          <h2>Whose laptop</h2>
          <select value={person.id} onChange={(e) => choose(e.target.value)} aria-label="Laptop user" disabled={Boolean(live.baseline)}>
            {live.people.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.title}</option>)}
          </select>
          <span className={styles.note}>Identity directory groups: {person.roles.join(", ")}</span>
        </div>
        <Access person={person} />
        {live.baseline && <p className={styles.note}>The audit has run for this person. Start over to audit another user.</p>}
      </div>
      <p className={styles.actions}>
        {live.planApproved
          ? <><span>Approved by {live.planApproved.by}, {when(live.planApproved.at)}.</span><a className={styles.primary} href={demoLink("audit")}>Scan the laptop →</a></>
          : <button className={styles.primary} disabled={busy} onClick={() => act({ action: "approve-plan" }, "audit")}>Approve the plan (as {live.team.requester.name}) →</button>}
      </p>
    </>
  );
}

// ---------- 3 · Scan ----------
function Audit({ live, act, busy, setError }) {
  const { view, rows } = useScan(Boolean(live.planApproved));
  const [path, setPath] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => {
    fetch("/api/demo/laptop/scan", { cache: "no-store" }).then((r) => r.json()).then((v) => setPath((p) => p || v.suggested)).catch(() => {});
  }, []);
  if (!live.planApproved) return <NotYet live={live} />;
  const person = personById(live.person);
  async function start(body) {
    setError(""); setNote(body ? "Starting…" : "Choose a folder in the window that opened on this laptop…");
    try {
      const v = await post("/api/demo/laptop/scan", body ?? "", body ? undefined : {});
      setNote(v.started ? "Scanning “" + v.folder + "”" : "");
    } catch (e) { setNote(""); setError(e.message); }
  }
  const s = view?.progress?.stats ?? {};
  const status = view?.status ?? "waiting";
  const totals = Object.entries(view?.progress?.totals ?? {}).sort((a, b) => b[1] - a[1]);
  const top = Math.max(1, ...totals.map(([, n]) => n));
  const audited = rows.map((r) => ({ ...r, audit: auditFile(r, person, live.policy) }));
  const breaches = audited.filter((r) => r.audit.verdict === "no-access" || r.audit.verdict === "violation").length;
  const noAccess = audited.filter((r) => r.audit.verdict === "no-access").length;
  const fresh = status === "done" && view && (!live.baseline || view.run > live.baseline.run);
  return (
    <>
      <Intro what={`The agent on this laptop reads a folder file by file and reports as it goes, for ${person.name}. It sends file names, types and the kinds of data found. File contents and the matched values never leave the laptop.`}
        why="This is the evidence: what is actually on the laptop, not what a questionnaire says." />
      <section className={ls.bar} data-status={status} aria-live="polite">
        <span className={ls.pulse} aria-hidden="true" />
        <strong>{{ waiting: "Waiting for the agent", scanning: "Scanning now", done: "Scan complete" }[status]}</strong>
        {view?.device && <span>Device: {view.device}</span>}
        {note && <span>{note}</span>}
        <button type="button" onClick={() => start(null)} disabled={status === "scanning"}>Choose a folder…</button>
        {status === "scanning" && <button type="button" onClick={() => fetch("/api/demo/laptop/scan", { method: "DELETE" })}>Stop</button>}
      </section>
      <form className={ls.pathForm} onSubmit={(e) => { e.preventDefault(); start({ folder: path }); }}>
        <label htmlFor="scan-path">Or type the folder's full path</label>
        <input id="scan-path" value={path} onChange={(e) => setPath(e.target.value)} spellCheck={false} />
        <button type="submit" disabled={status === "scanning"}>Scan this folder</button>
      </form>
      <section className={ls.counters} aria-label="Scan progress">
        <div><strong>{s.files_seen ?? 0}</strong><span>files read</span></div>
        <div data-tone={s.with_findings ? "critical" : undefined}><strong>{s.with_findings ?? 0}</strong><span>with personal data or secrets</span></div>
        <div><strong>{s.clean ?? 0}</strong><span>clean</span></div>
        <div data-tone={(s.files_seen ?? 0) - (s.inspected ?? 0) ? "warning" : undefined}><strong>{Math.max(0, (s.files_seen ?? 0) - (s.inspected ?? 0))}</strong><span>not inspected</span></div>
        <div data-tone={breaches ? "critical" : undefined}><strong>{breaches}</strong><span>break the policy</span></div>
        <div data-tone={noAccess ? "critical" : undefined}><strong>{noAccess}</strong><span>from systems {person.name.split(" ")[0]} cannot access</span></div>
      </section>
      {fresh && (
        <p className={styles.actions}><button className={styles.primary} disabled={busy} onClick={() => act({ action: "baseline" }, "findings")}>See the findings →</button></p>
      )}
      <div className={ls.twin}>
        <section className={ls.panel}>
          <h2>Found so far</h2>
          {totals.length === 0 ? <p className={ls.muted}>Nothing yet.</p> : (
            <ul className={ls.cats}>
              {totals.map(([k, n]) => (
                <li key={k} data-tone={secrets.has(k) ? "critical" : "warning"}><span>{k}</span><i style={{ width: Math.max(4, (n / top) * 100) + "%" }} /><b>{n}</b></li>
              ))}
            </ul>
          )}
        </section>
        <section className={ls.panel}>
          <h2>Files, as they are parsed <span className={ls.muted}>({rows.length})</span></h2>
          {rows.length === 0 ? <p className={ls.muted}>No files yet.</p> : (
            <div className={ls.scroll}>
              <table>
                <thead><tr><th>File</th><th>Type</th><th>Found</th><th>Policy and access</th></tr></thead>
                <tbody>
                  {audited.map((r) => (
                    <tr key={r.seq} data-status={r.status}>
                      <td className={ls.path}>{r.file.replace(/^folder-\d+\//, "")}</td>
                      <td>{r.kind}</td>
                      <td>
                        {r.status === "not inspected" && <span className={ls.muted}>Not inspected ({r.reason})</span>}
                        {Object.entries(r.categories).map(([k, n]) => <span key={k} className={ls.chip} data-tone={secrets.has(k) ? "critical" : "warning"}>{k} ×{n}</span>)}
                      </td>
                      <td data-verdict={r.audit.verdict}>{r.status === "duplicate" ? "Duplicate · " : ""}{verdictText[r.audit.verdict]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </>
  );
}

// ---------- 4 · Findings ----------
function Findings({ live }) {
  const [page, setPage] = useState(1);
  if (!live.baseline) return <NotYet live={live} />;
  const person = personById(live.baseline.person);
  const f = live.findings;
  const perPage = 6;
  const shown = f.slice((page - 1) * perPage, page * perPage);
  const st = live.baseline.stats;
  return (
    <>
      <Intro what={`Every file on ${person.name}'s laptop was checked against ${live.baseline.policy} and against what ${person.name.split(" ")[0]} can access. Each finding quotes the rule it breaks.`}
        why="Files from systems the person cannot open are the clearest sign of a leak: the data left its system and landed somewhere it should not be." />
      <section className={ls.counters}>
        <div data-tone="critical"><strong>{f.length}</strong><span>findings</span></div>
        <div data-tone="critical"><strong>{f.filter((x) => x.severity === "critical").length}</strong><span>critical</span></div>
        <div data-tone="critical"><strong>{f.filter((x) => x.verdict === "no-access").length}</strong><span>from systems {person.name.split(" ")[0]} cannot access</span></div>
        <div><strong>{st.files_seen ?? 0}</strong><span>files read</span></div>
        <div data-tone="warning"><strong>{Math.max(0, (st.files_seen ?? 0) - (st.inspected ?? 0))}</strong><span>not inspected, never counted as clean</span></div>
      </section>
      <section className={ls.panel}>
        <ul className={ls.breaches}>
          {shown.map((x) => (
            <li key={x.file} data-verdict={x.verdict}>
              <div className={ls.findingHead}>
                <span className={ls.path}>{x.name}</span>
                <span className={ls.sev} data-sev={x.severity}>{x.severity}</span>
              </div>
              <div className={ls.muted}>Source: {x.source ?? "not mapped"}{x.access === false ? ` · ${person.name} has no access` : x.access ? " · has access" : ""}{x.duplicate ? " · duplicate copy" : ""}{x.environment && x.environment !== "production" ? " · " + x.environment + " copy" : ""}</div>
              <Reasons reasons={x.reasons} />
            </li>
          ))}
        </ul>
        <Pager total={f.length} page={Math.min(page, Math.max(1, Math.ceil(f.length / perPage)))} setPage={setPage} perPage={perPage} />
      </section>
      <p className={styles.actions}><a className={styles.primary} href={demoLink("fix")}>Fix them →</a></p>
    </>
  );
}

// ---------- 5 · Fix ----------
function Fix({ live, act, busy, refresh }) {
  const [page, setPage] = useState(1);
  const [exception, setException] = useState({});
  const verifying = Boolean(live.verifying);
  const { view } = useScan(verifying);
  // The server confirms the re-check when the scan finishes; follow it until then.
  useEffect(() => {
    if (!verifying) return;
    const id = setInterval(() => refresh().catch(() => {}), 1000);
    return () => clearInterval(id);
  }, [verifying, refresh]);
  if (!live.baseline) return <NotYet live={live} />;
  // Same order as the findings (most serious first), so an item stays in place while it is worked on.
  const f = live.findings;
  const perPage = 6;
  const current = Math.min(page, Math.max(1, Math.ceil(f.length / perPage)));
  const shown = f.slice((current - 1) * perPage, current * perPage);
  const count = (st) => live.findings.filter((x) => x.fix?.status === st).length;
  const open = live.findings.filter((x) => !x.fix || x.fix.status === "failed");
  const { requester, approver } = live.team;
  const bulk = (action, files) => act({ action, files });
  return (
    <>
      <Intro what={`${requester.name} (${requester.title}) asks for each fix; ${approver.name} (${approver.title}) approves it. The file is then moved off the laptop folder into a quarantine folder, and the agent scans again to prove it is gone.`}
        why="No single person changes anything, and nothing is marked fixed until an independent re-check confirms it." />
      <section className={ls.counters}>
        <div data-tone={open.length ? "critical" : undefined}><strong>{open.length}</strong><span>open</span></div>
        <div data-tone={count("requested") ? "warning" : undefined}><strong>{count("requested")}</strong><span>waiting for approval</span></div>
        <div><strong>{count("approved")}</strong><span>approved</span></div>
        <div data-tone={count("executed") ? "warning" : undefined}><strong>{count("executed")}</strong><span>waiting for re-check</span></div>
        <div><strong>{count("verified") + count("accepted")}</strong><span>fixed or excepted</span></div>
      </section>
      <div className={styles.card}>
        <div className={ls.actions}>
          {open.some((x) => x.severity === "critical") && <button disabled={busy} onClick={() => bulk("request-fix", open.filter((x) => x.severity === "critical").map((x) => x.file))}>Request quarantine for all {open.filter((x) => x.severity === "critical").length} critical (as {requester.name.split(" ")[0]})</button>}
          {count("requested") > 0 && <button disabled={busy} onClick={() => bulk("approve-fix", live.findings.filter((x) => x.fix?.status === "requested").map((x) => x.file))}>Approve all {count("requested")} requests (as {approver.name.split(" ")[0]})</button>}
          {count("approved") > 0 && <button disabled={busy} onClick={() => bulk("execute-fix", live.findings.filter((x) => x.fix?.status === "approved").map((x) => x.file))}>Carry out {count("approved")} approved fixes</button>}
          <button className={styles.primary} disabled={busy || verifying || !count("executed")} onClick={() => act({ action: "verify" })}>
            {verifying ? "Re-checking… " + (view?.progress?.stats?.files_seen ?? 0) + " files" : "Re-check the folder"}
          </button>
        </div>
        {live.verifiedAt && !verifying && <p className={styles.note}>Last re-check: {when(live.verifiedAt)}.</p>}
      </div>
      <section className={ls.panel}>
        <ul className={ls.breaches}>
          {shown.map((x) => {
            const fx = x.fix;
            return (
              <li key={x.file} data-verdict={fx?.status === "verified" || fx?.status === "accepted" ? "done" : x.verdict}>
                <div className={ls.findingHead}>
                  <span className={ls.path}>{x.name}</span>
                  <span className={ls.sev} data-sev={x.severity}>{x.severity}</span>
                  <span className={ls.status} data-status={fx?.status ?? "open"}>{fx ? statusText[fx.status] : "Open"}</span>
                </div>
                <div className={ls.muted}>{x.reasons.map((r) => r.text).join(" · ")}</div>
                {fx && (
                  <ol className={ls.trail}>
                    <li>Requested by {fx.requestedBy} · {when(fx.requestedAt)} · {fx.action === "exception" ? "exception: " + fx.reason : "quarantine the file"}</li>
                    {fx.approvedBy && <li>Approved by {fx.approvedBy} · {when(fx.approvedAt)}</li>}
                    {fx.executedAt && <li>{fx.action === "exception" ? "Exception recorded" : "Moved to " + fx.quarantine} · {when(fx.executedAt)}</li>}
                    {fx.verifiedAt && <li>Re-check confirmed it is no longer in the folder · {when(fx.verifiedAt)}</li>}
                    {fx.status === "failed" && <li>Re-check still found the file. Request the fix again.</li>}
                  </ol>
                )}
                <div className={ls.actions}>
                  {(!fx || fx.status === "failed") && (
                    <>
                      <button disabled={busy} onClick={() => act({ action: "request-fix", file: x.file, fix: "quarantine" })}>Request quarantine (as {requester.name.split(" ")[0]})</button>
                      {exception[x.file] === undefined
                        ? <button disabled={busy} onClick={() => setException({ ...exception, [x.file]: "" })}>Request an exception…</button>
                        : <form className={ls.inline} onSubmit={(e) => { e.preventDefault(); act({ action: "request-fix", file: x.file, fix: "exception", reason: exception[x.file] }); }}>
                            <input aria-label="Reason for the exception" placeholder="Reason, e.g. approved by HR until 31 Dec" value={exception[x.file]} onChange={(e) => setException({ ...exception, [x.file]: e.target.value })} />
                            <button type="submit" disabled={busy || !exception[x.file].trim()}>Request</button>
                          </form>}
                    </>
                  )}
                  {fx?.status === "requested" && <button disabled={busy} onClick={() => act({ action: "approve-fix", file: x.file })}>Approve (as {approver.name.split(" ")[0]})</button>}
                  {fx?.status === "approved" && <button className={styles.primary} disabled={busy} onClick={() => act({ action: "execute-fix", file: x.file })}>{fx.action === "exception" ? "Record the exception" : "Quarantine the file"}</button>}
                </div>
              </li>
            );
          })}
        </ul>
        <Pager total={f.length} page={current} setPage={setPage} perPage={perPage} />
      </section>
      <p className={styles.actions}><a className={styles.primary} href={demoLink("report")}>See the report →</a></p>
    </>
  );
}

// ---------- 6 · Report ----------
function Report({ live, act, busy }) {
  const r = live.report;
  if (!r) return <NotYet live={live} />;
  const tally = (st) => r.findings.filter((f) => f.status === st).length;
  function download() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(r, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url; a.download = "laptop-audit-report.json"; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <>
      <div className={styles.card}>
        <h2>{r.laptop.user.name}'s laptop ({r.laptop.device ?? "this laptop"})</h2>
        <p className={styles.note}>
          Folder “{r.folder}” · policy {r.policy.name} ({r.policy.rules} rules) · plan approved by {r.plan?.by}, {when(r.plan?.at)} · scanned {when(r.scannedAt)}{r.verifiedAt ? " · re-checked " + when(r.verifiedAt) : ""}
        </p>
        <section className={ls.counters}>
          <div><strong>{r.stats.files_seen ?? 0}</strong><span>files read</span></div>
          <div data-tone="critical"><strong>{r.findings.length}</strong><span>findings</span></div>
          <div data-tone={tally("open") ? "critical" : undefined}><strong>{tally("open") + tally("in progress") + tally("fix failed")}</strong><span>still open</span></div>
          <div><strong>{tally("fixed")}</strong><span>fixed and confirmed</span></div>
          <div><strong>{tally("exception")}</strong><span>approved exceptions</span></div>
        </section>
        <div className={styles.reportActions}>
          <button onClick={() => window.print()}>Print or save as PDF</button>
          <button onClick={download}>Download JSON</button>
          <button disabled={busy} onClick={() => act({ action: "reset" }, "policies")}>Start a new audit</button>
        </div>
      </div>
      <div className={styles.card}>
        <h2>Checks from the policy</h2>
        <div className={ls.scroll}>
          <table className={styles.table}>
            <thead><tr><th>Check</th><th>Policy</th><th>Files failing</th><th>Still open</th></tr></thead>
            <tbody>
              {r.checks.map((c) => (
                <tr key={c.id}><td>{c.title}</td><td><q>{c.quote}</q> <span className={styles.note}>line {c.line}</span></td><td>{c.failing}</td><td>{c.open || (c.failing ? "0 ✓" : "–")}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className={styles.card}>
        <h2>Findings</h2>
        <div className={ls.scroll}>
          <table className={styles.table}>
            <thead><tr><th>File</th><th>Severity</th><th>Why</th><th>Status</th></tr></thead>
            <tbody>
              {r.findings.map((f) => (
                <tr key={f.file}>
                  <td className={ls.path}>{f.file}</td>
                  <td>{f.severity}</td>
                  <td>{f.reasons.map((x) => x.text).join(" · ")}</td>
                  <td>{f.status}{f.fix?.approvedBy ? <div className={styles.note}>{f.fix.requestedBy} → {f.fix.approvedBy}</div> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {r.notInspected.length > 0 && <p className={styles.note}>Not inspected (never counted as clean): {r.notInspected.map((n) => `${n.name} (${n.reason})`).join(", ")}.</p>}
      </div>
      <div className={styles.card}>
        <h2>What happened</h2>
        <ol className={ls.trail}>{r.history.map((h, i) => <li key={i}>{when(h.at)} · {h.text}</li>)}</ol>
        <p className={styles.note}>Report fingerprint (SHA-256): <code style={{ wordBreak: "break-all" }}>{r.fingerprint}</code>. It changes if anything in the report changes.</p>
      </div>
    </>
  );
}

export default function LiveFlow({ screen }) {
  const [live, setLive] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    const r = await fetch("/api/demo/live", { cache: "no-store" });
    if (!r.ok) throw Error("ComplyOS could not load. Reload the page to try again.");
    setLive(await r.json());
  }, []);
  useEffect(() => { refresh().catch((e) => setError(e.message)); }, [refresh]);
  const act = useCallback(async (body, destination) => {
    setBusy(true); setError("");
    try {
      setLive(await post("/api/demo/live", body));
      if (destination) window.location.assign(demoLink(destination));
    } catch (e) { setError(e.message); }
    setBusy(false);
  }, []);
  const props = { live, act, busy, refresh, setError };
  const Screen = { overview: Start, policies: Policies, plan: Plan, audit: Audit, findings: Findings, fix: Fix, report: Report }[screen];
  const i = demoSteps.findIndex(([id]) => id === screen);
  return (
    <main className={styles.workspace + " " + ls.flow}>
      <p className={styles.company}>Live laptop audit{live?.scan?.device ? " · " + live.scan.device : ""}</p>
      <h1>{titles[screen]}</h1>
      {screen !== "overview" && <Stepper screen={screen} />}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {live ? <Screen {...props} /> : !error && <p role="status">Loading…</p>}
      {live && screen !== "overview" && (
        <p className={styles.pager + " " + styles.noPrint}>
          <a href={demoLink(i > 0 ? demoSteps[i - 1][0] : "overview")}>← {i > 0 ? demoSteps[i - 1][1] : "Start"}</a>
          {i < demoSteps.length - 1 && demoSteps.findIndex(([id]) => id === live.step) > i && <a href={demoLink(demoSteps[i + 1][0])}>{demoSteps[i + 1][1]} →</a>}
        </p>
      )}
    </main>
  );
}
