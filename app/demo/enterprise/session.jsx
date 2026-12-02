"use client";
import { useEffect, useState } from "react";
import { AgentFlow, EvidenceExamples } from "./agent-graphs";
import { demoLink, demoSteps } from "./screens";
import {
  accessText,
  actorText,
  checkText,
  company,
  describe,
  eventText,
  leaver,
  systemText,
  team,
  when,
  ticketFor,
  laptopScan,
  frameworkMap,
} from "./story";
import styles from "../audit.module.css";

const endpoint = "/api/demo/workspace";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const systemName = (id) => systemText[id]?.[0] ?? id;

function download(name, payload) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Where the story currently is, so every page can point to the right next step.
function currentStep(data) {
  if (!data.analysis) return "policies";
  if (!data.latest) return data.analysis.controls.length ? "plan" : "policies";
  if (data.targets.length && !data.verifiedAt) return "fix";
  return "report";
}

function Stepper({ screen }) {
  const index = demoSteps.findIndex(([id]) => id === screen);
  return (
    <ol className={styles.stepper} aria-label="Audit steps">
      {demoSteps.map(([id, label], i) => (
        <li
          key={id}
          data-state={i < index ? "done" : i === index ? "current" : "todo"}
          aria-current={i === index ? "step" : undefined}
        >
          <a href={demoLink(id)}>
            <span>{i + 1}</span>
            {label}
          </a>
        </li>
      ))}
    </ol>
  );
}

function Intro({ what, why }) {
  return (
    <div className={styles.intro}>
      <p>
        <strong>What happens here:</strong> {what}
      </p>
      {why && (
        <p>
          <strong>Why it matters:</strong> {why}
        </p>
      )}
    </div>
  );
}

function NotYet({ data }) {
  const step = currentStep(data);
  const label = demoSteps.find(([id]) => id === step)[1];
  return (
    <div className={styles.card}>
      <p>This step opens once the earlier steps are done.</p>
      <a className={styles.primary} href={demoLink(step)}>
        Continue with “{label}” →
      </a>
    </div>
  );
}

function Log({ lines }) {
  if (!lines.length) return null;
  return (
    <ol className={styles.log} aria-live="polite">
      {lines.map((line, i) => (
        <li key={i} data-done={line.done || undefined}>
          {line.text}
        </li>
      ))}
    </ol>
  );
}

// ---------- Start ----------
function Start({ data, busy, act }) {
  return (
    <>
      <Intro
        what={
          "We follow one real-world audit from start to finish. " +
          company +
          " wants to know if it is following its own security policies."
        }
        why="Most companies only find out at the annual audit, from a spreadsheet. ComplyOS checks continuously and proves every fix."
      />
      <div className={styles.card}>
        <h2>The story in six steps</h2>
        <ol className={styles.plainList}>
          <li>Load the company’s written policies.</li>
          <li>AI turns the policies into a checklist, quoting each rule.</li>
          <li>Connect to company systems (read-only) and run the checks.</li>
          <li>See what is wrong, in plain language, with an owner for each item.</li>
          <li>Fix a real problem with a two-person approval, then prove it is fixed.</li>
          <li>Hand the auditor a report with the evidence.</li>
        </ol>
        <p className={styles.actions}>
          <a className={styles.primary} href={demoLink(currentStep(data))}>
            {data.analysis ? "Continue →" : "Start the audit →"}
          </a>
          {data.analysis && (
            <button disabled={busy} onClick={() => act([["reset"]], "policies")}>
              Start over
            </button>
          )}
        </p>
      </div>
    </>
  );
}

// ---------- 1. Policies ----------
function Policies({ data, busy, act, upload, setLog, log }) {
  async function read() {
    setLog([]);
    for (const doc of data.docs) {
      setLog((l) => [...l, { text: "Reading “" + doc.name + "”…" }]);
      await wait(700);
    }
    setLog((l) => [...l, { text: "Matching each rule to a check we can test…" }]);
    await wait(700);
    await act([["analyze"]], "plan");
  }
  return (
    <>
      <Intro
        what="These are the company’s own written rules. The compliance team uploads them once."
        why="The audit is based on the company’s policies, so every result can be traced back to a sentence someone approved."
      />
      <div className={styles.card}>
        <h2>{data.docs.length} policy documents</h2>
        {data.docs.map((doc) => (
          <details key={doc.name} className={styles.doc}>
            <summary>{doc.name}</summary>
            <pre>{doc.text}</pre>
          </details>
        ))}
        <Log lines={log} />
        <p className={styles.actions}>
          {data.analysis ? (
            <a className={styles.primary} href={demoLink("plan")}>
              See the audit plan →
            </a>
          ) : (
            <button className={styles.primary} disabled={busy} onClick={read}>
              {busy ? "Reading…" : "Let AI read the policies"}
            </button>
          )}
        </p>
        {!data.analysis && (
          <details>
            <summary>Use your own documents instead</summary>
            <p>Upload up to eight .txt or .md files (64 KB each).</p>
            <input
              type="file"
              accept=".txt,.md"
              multiple
              disabled={busy}
              onChange={(event) => upload(Array.from(event.target.files))}
            />
          </details>
        )}
      </div>
    </>
  );
}

// ---------- 2. Plan ----------
function Plan({ data }) {
  const { analysis } = data;
  if (!analysis) return <NotYet data={data} />;
  if (!analysis.controls.length)
    return (
      <div className={styles.card}>
        <p>
          The AI found no rules it can test automatically in these documents.
        </p>
        <a href={demoLink("policies")}>Go back and choose other documents</a>
      </div>
    );
  return (
    <>
      <Intro
        what={
          "The AI read " +
          analysis.documents.length +
          " documents and turned them into " +
          analysis.controls.length +
          " checks. Each check quotes the exact rule it comes from and lists the systems it needs."
        }
        why="A person reviews and approves the plan before anything is checked. The AI never decides on its own what to look at."
      />
      {analysis.controls.map((control, i) => (
        <div className={styles.card} key={control.id}>
          <p className={styles.eyebrow}>Check {i + 1}</p>
          <h2>{checkText[control.id].title}</h2>
          {control.citations.map((c, j) => (
            <blockquote key={j}>
              “{c.quote.replace(/^§[\d.]+\s*/, "")}”
              <cite>
                {c.file}, line {c.line}
              </cite>
            </blockquote>
          ))}
          <p>
            <strong>Needs:</strong> {control.needs.map(systemName).join(" · ")}
          </p>
        </div>
      ))}
      {analysis.unmatched.length > 0 && (
        <p className={styles.note}>
          {analysis.unmatched.length} lines (titles and rules like training)
          can’t be checked automatically. They stay with the compliance team.
        </p>
      )}
      <p className={styles.actions}>
        <a className={styles.primary} href={demoLink("audit")}>
          {data.latest ? "See the audit →" : "Approve the plan →"}
        </a>
      </p>
    </>
  );
}

// ---------- 3. Audit ----------
function Audit({ data, scope, setScope, busy, act, log, setLog }) {
  if (!data.analysis?.controls.length) return <NotYet data={data} />;
  const done = Boolean(data.latest);
  const counts = {
    hr: data.counts.people.toLocaleString() + " people",
    pg: "permissions for 42 database roles",
    entra: data.counts.people.toLocaleString() + " accounts",
    aws: "318 role assignments",
    github: "126 members",
    iga: "57 approved exceptions",
    files: data.counts.files.toLocaleString() + " files",
    devices: data.counts.devices.toLocaleString() + " laptops",
  };
  async function run() {
    setLog([]);
    for (const id of scope) {
      setLog((l) => [...l, { text: "Connecting to " + systemName(id) + "…" }]);
      await wait(450);
      setLog((l) => [
        ...l.slice(0, -1),
        { text: systemName(id) + " · read " + counts[id], done: true },
      ]);
    }
    setLog((l) => [...l, { text: "Comparing what we found against the 4 checks…" }]);
    await wait(800);
    await act([["audit", { scope }]], "findings");
  }
  return (
    <>
      <Intro
        what="ComplyOS connects to the systems the plan needs. It only reads settings and permission lists. It never changes anything and never reads private content like salaries."
        why="The IT team can approve read-only access quickly, because nothing can break."
      />
      <div className={styles.card}>
        <h2>
          {done ? "Systems checked" : "Systems to connect"} ({scope.length} of{" "}
          {data.requested.length})
        </h2>
        <ul className={styles.systems}>
          {data.requested.map((id) => (
            <li key={id}>
              <label>
                <input
                  type="checkbox"
                  checked={scope.includes(id)}
                  disabled={busy || done}
                  onChange={(event) =>
                    setScope(
                      event.target.checked
                        ? [...scope, id]
                        : scope.filter((s) => s !== id),
                    )
                  }
                />
                <span>
                  <strong>{systemText[id][0]}</strong>
                  <small>{systemText[id][1]}</small>
                </span>
              </label>
              <em data-tone={scope.includes(id) ? "passing" : "unknown"}>
                {done ? (scope.includes(id) ? "Checked" : "Skipped") : scope.includes(id) ? "Read-only" : "Skipped"}
              </em>
            </li>
          ))}
        </ul>
        <Log lines={log} />
        <p className={styles.actions}>
          {done ? (
            <a className={styles.primary} href={demoLink("findings")}>
              See the findings →
            </a>
          ) : (
            <button
              className={styles.primary}
              disabled={busy || !scope.length}
              onClick={run}
            >
              {busy ? "Running…" : "Run the audit"}
            </button>
          )}
        </p>
        {!done && scope.length < data.requested.length && (
          <p className={styles.note}>
            Skipped systems are reported as “not checked”. The audit never
            assumes they are fine.
          </p>
        )}
      </div>
    </>
  );
}

// ---------- 4. Findings ----------
function Findings({ data, busy, act }) {
  const { latest, baseline } = data;
  if (!latest) return <NotYet data={data} />;
  const rows = baseline;
  const leaverItems = rows
    .filter((r) => ["database", "identity"].includes(r.id))
    .flatMap((r) => r.findings);
  const otherItems = rows
    .filter((r) => !["database", "identity"].includes(r.id))
    .flatMap((r) => r.findings.map((f) => ({ check: r.id, ...describe(f), ticket: ticketFor(f), publicLink: f.startsWith("DOC-18") })));
  const unknown = rows.flatMap((r) => [
    ...r.unknown.map((f) => ({ check: r.id, ...describe(f), ticket: ticketFor(f) })),
    ...(r.missing.length
      ? [
          {
            check: r.id,
            title: checkText[r.id].short + " was not checked",
            detail: "Missing: " + r.missing.map(systemName).join(", "),
            owner: "Compliance team",
            next: "Connect the missing system and re-run",
          },
        ]
      : []),
  ]);
  const problems = (leaverItems.length ? 1 : 0) + otherItems.length;
  const fixed = Boolean(data.verifiedAt);
  return (
    <>
      <Intro
        what={
          "The audit checked " +
          data.counts.people.toLocaleString() +
          " people, " +
          data.counts.files +
          " files and " +
          data.counts.devices +
          " laptops in a few seconds. Here is what needs attention, in plain words, with who should fix it."
        }
        why="Most results are clean. The team only sees what needs a decision."
      />
      <div className={styles.tiles}>
        <div data-tone="critical">
          <strong>{problems}</strong>Problems to fix
        </div>
        <div data-tone="warning">
          <strong>{unknown.length}</strong>Need more information
        </div>
        <div data-tone="passing">
          <strong>
            {(
              data.counts.people +
              data.counts.files +
              data.counts.devices -
              problems -
              unknown.length
            ).toLocaleString()}
          </strong>
          Passed
        </div>
      </div>

      <h2 className={styles.section}>Problems to fix</h2>
      {leaverItems.length > 0 && (
        <div className={styles.card} data-priority={fixed ? undefined : "high"}>
          <p className={styles.eyebrow} data-tone={fixed ? "passing" : "critical"}>
            {fixed ? "Fixed and verified" : "Highest priority"}
          </p>
          <h3>
            {leaver.name} left on {leaver.left} but can still access{" "}
            {leaverItems.length} company systems
          </h3>
          <ul>
            {leaverItems.map((f) => (
              <li key={f}>{accessText[sourceOf(f)]}</li>
            ))}
          </ul>
          <p>
            <strong>Owner:</strong> Identity team · <strong>Rule:</strong>{" "}
            Employee Exit Procedure §2 and §3
          </p>
          <a className={styles.primary} href={demoLink(fixed ? "report" : "fix")}>
            {fixed ? "See the proof in the report →" : "Fix this now →"}
          </a>
        </div>
      )}
      {otherItems.map((item) => (
        <div className={styles.card} key={item.title}>
          <h3>{item.title}</h3>
          {item.detail && <p>{item.detail}</p>}
          <p>
            <strong>Owner:</strong> {item.owner} · <strong>Next step:</strong>{" "}
            {item.next}
          </p>
          {item.ticket && (
            <p className={styles.note}>
              {item.ticket.system} ticket <strong>{item.ticket.id}</strong> opened for the {item.ticket.team}. It updates
              and closes on its own when ComplyOS sees the problem fixed.
            </p>
          )}
          {item.publicLink && <LinkRemoval data={data} busy={busy} act={act} />}
        </div>
      ))}
      <div className={styles.card}>
        <p className={styles.eyebrow} data-tone="critical">Laptop data scan</p>
        <h3>
          {laptopScan.owner}'s laptop {laptopScan.device} still holds a payroll export with personal data
        </h3>
        <p>
          <code>{laptopScan.file}</code>: {laptopScan.confirmed.map(([k, n]) => n + " " + k).join(" and ")}{" "}
          <span data-tone="passing">confirmed</span> (checksum valid and named by the column header);{" "}
          {laptopScan.toReview.map(([k, n]) => n + " " + k).join(", ")} to review.
        </p>
        <p className={styles.note}>
          Only counts left the laptop. The values were checked on the laptop itself and never sent to ComplyOS.
          Jira ticket <strong>SEC-144</strong> opened for the IT endpoint team: collect or wipe the laptop.
        </p>
      </div>

      <h2 className={styles.section}>Need more information</h2>
      {unknown.length ? (
        unknown.map((item) => (
          <div className={styles.card} key={item.title}>
            <h3>{item.title}</h3>
            {item.detail && <p>{item.detail}</p>}
            <p>
              <strong>Owner:</strong> {item.owner} · <strong>Next step:</strong>{" "}
              {item.next}
            </p>
            {item.ticket && <p className={styles.note}>{item.ticket.system} ticket <strong>{item.ticket.id}</strong> opened for the {item.ticket.team}.</p>}
          </div>
        ))
      ) : (
        <p>Nothing. Every check had the evidence it needed.</p>
      )}

      <details className={styles.more}>
        <summary>How did the AI reach these results?</summary>
        <AgentFlow data={data} />
        <EvidenceExamples data={data} />
      </details>
    </>
  );
}

// Two-person removal of a public link, with a re-scan that proves the link is gone.
function LinkRemoval({ data, busy, act }) {
  const order = [null, "requested", "approved", "verified"];
  const at = order.indexOf(data.linkStatus ?? null);
  const steps = [
    ["Request link removal (as Alex)", team.analyst.name + " requested removal of the “Anyone with the link” link."],
    ["Approve (as Priya)", team.officer.name + " approved. The link was removed; people with direct access keep it."],
    ["Re-scan the file", "A fresh read-only scan confirms the file is no longer shared publicly. Ticket INC0041207 closed."],
  ];
  return (
    <div className={styles.noPrint}>
      {steps.slice(0, at).map(([, done]) => (
        <p key={done} data-tone="passing">✓ {done}</p>
      ))}
      {at < steps.length && (
        <p className={styles.actions}>
          <button disabled={busy} onClick={() => act([["fix-link"]])}>{steps[at][0]}</button>
        </p>
      )}
    </div>
  );
}

function sourceOf(finding) {
  const name = finding.split(" → ")[1];
  return { PostgreSQL: "pg", "Entra ID": "entra", "AWS IAM": "aws", GitHub: "github" }[name];
}

// ---------- 5. Fix ----------
const fixSteps = [
  ["ready", "Request removal", team.analyst],
  ["proposed", "Second person approves", team.officer],
  ["approved", "Remove access", null],
  ["executed", "Check again", null],
];

function Fix({ data, busy, act }) {
  if (!data.latest) return <NotYet data={data} />;
  if (!data.targets.length)
    return (
      <div className={styles.card}>
        <p>This audit found no access to remove.</p>
        <a className={styles.primary} href={demoLink("report")}>
          Open the report →
        </a>
      </div>
    );
  const { status, verifiedAt } = data;
  const verified = Boolean(verifiedAt);
  const order = ["ready", "proposed", "approved", "partial", "executed", "verified"];
  const at = order.indexOf(status);
  const stepIndex = { ready: 0, proposed: 1, approved: 2, partial: 2, executed: 3, verified: 4 }[status];
  const open = new Set(data.grants.map((g) => g.source));

  const action = {
    ready: {
      who: team.analyst,
      text: "Alex reviews the 4 accesses and asks to remove all of them. Nothing changes yet.",
      button: "Request removal (as Alex)",
    },
    proposed: {
      who: team.officer,
      text: "A second person must approve. Priya sees exactly what will be removed and from where.",
      button: "Approve (as Priya)",
    },
    approved: {
      who: null,
      text: "ComplyOS removes only the approved accesses, and nothing else.",
      button: "Remove the access",
    },
    partial: {
      who: null,
      text: "The payroll database did not respond, so 1 access is still open. This happens in real life. ComplyOS does not mark the case as done.",
      button: "Retry the payroll database",
      warn: true,
    },
    executed: {
      who: null,
      text: "Don’t trust the change, check it. ComplyOS reads every system again, the same read-only way as the audit.",
      button: "Check again",
    },
  }[status];

  return (
    <>
      <Intro
        what={
          leaver.name +
          " left the company, but 4 accesses were never removed. We fix it with two people involved, then prove it worked."
        }
        why="Auditors want proof that access was removed, not just a ticket marked done."
      />
      <div className={styles.card}>
        <p className={styles.eyebrow}>Case</p>
        <h2>{leaver.name}</h2>
        <p>
          {leaver.job} · Left {leaver.left} (from the HR directory) · Employee ID{" "}
          {leaver.id}
        </p>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>System</th>
              <th>Access</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {data.targets.map((id) => {
              const isOpen = open.has(id);
              const state = verified ? "Removed and verified" : isOpen ? "Still open" : "Removed, not yet checked";
              return (
                <tr key={id}>
                  <td>{systemName(id)}</td>
                  <td>{accessText[id]}</td>
                  <td data-tone={verified ? "passing" : isOpen ? "critical" : "warning"}>
                    {state}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <ol className={styles.fixSteps} aria-label="Fix progress">
        {fixSteps.map(([id, label, person], i) => (
          <li
            key={id}
            data-state={i < stepIndex ? "done" : i === stepIndex ? "current" : "todo"}
          >
            <strong>{label}</strong>
            <small>{person ? person.name + ", " + person.role : "ComplyOS"}</small>
          </li>
        ))}
      </ol>

      {verified ? (
        <div className={styles.card} data-priority="done">
          <h2>Fixed and proven</h2>
          <p>
            A fresh read-only check on {when(verifiedAt)} confirmed all 4 accesses
            are gone. The evidence is saved in the report.
          </p>
          <a className={styles.primary} href={demoLink("report")}>
            Open the report →
          </a>
        </div>
      ) : (
        <div className={styles.card} data-priority={action.warn ? "warn" : undefined}>
          {action.who && (
            <p className={styles.eyebrow}>
              Signed in as {action.who.name}, {action.who.role}
            </p>
          )}
          <p>{action.text}</p>
          <button
            className={styles.primary}
            disabled={busy || at < 0}
            onClick={() =>
              act([["remediate"]], null, status === "executed" ? 1200 : 600)
            }
          >
            {busy ? "Working…" : action.button}
          </button>
        </div>
      )}

      {data.history.length > 0 && <History items={data.history} />}
    </>
  );
}

function History({ items }) {
  return (
    <div className={styles.card}>
      <h2>Activity log</h2>
      <ol className={styles.timeline}>
        {items.map((item, i) => (
          <li key={i}>
            <time>{when(item.time)}</time>
            <strong>{actorText[item.actor] ?? item.actor}</strong>
            <span>{eventText[item.event] ?? item.event}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ---------- 6. Report ----------
function Report({ data, busy, act }) {
  const { latest, baseline, verifiedAt, history, auditAt, analysis, scope } = data;
  if (!latest) return <NotYet data={data} />;
  const leaverOpen = data.targets.length && !verifiedAt;
  return (
    <>
      <Intro
        what="This is what the auditor receives. Every result links back to the policy rule and the evidence collected."
        why="Audit prep goes from weeks of screenshots and spreadsheets to one click."
      />
      <p className={styles.actions + " " + styles.noPrint}>
        <button onClick={() => window.print()}>Print or save as PDF</button>
        <button onClick={() => exportAudit(data)}>Download data (JSON)</button>
      </p>
      <div className={styles.card}>
        <p className={styles.eyebrow}>{company} · Access and data protection audit</p>
        <h2>Summary</h2>
        <p>
          Audit run {when(auditAt)} · {analysis.controls.length} checks ·{" "}
          {scope.length} systems · {analysis.documents.length} policy documents
        </p>
        <p>
          <strong>Coverage: scanned {(scope.length + data.counts.devices - 1).toLocaleString()} of an estimated {(scope.length + data.counts.devices).toLocaleString()} systems.</strong>{" "}
          {data.counts.devices.toLocaleString()} laptops are known (one has not reported, and is counted as not checked) and {scope.length} systems are connected. Nothing silent is counted as clean.
        </p>
        <p data-tone={leaverOpen ? "warning" : "passing"}>
          {leaverOpen
            ? "The former employee case is still open."
            : verifiedAt
              ? "Former employee access removed, approved by two people and verified on " +
                when(verifiedAt) +
                "."
              : "No former employee access was found."}
        </p>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Check</th>
              <th>Found</th>
              <th>Still open</th>
              <th>Not checked</th>
            </tr>
          </thead>
          <tbody>
            {latest.map((r) => {
              const before = baseline.find((b) => b.id === r.id);
              return (
                <tr key={r.id}>
                  <td>
                    <a href={"#check-" + r.id}>{checkText[r.id].short}</a>
                  </td>
                  <td>{before?.findings.length ?? 0}</td>
                  <td data-tone={r.findings.length ? "critical" : "passing"}>
                    {r.findings.length}
                  </td>
                  <td data-tone={r.unknown.length || r.missing.length ? "warning" : undefined}>
                    {r.unknown.length + (r.missing.length ? 1 : 0)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {latest.map((r) => {
        const before = baseline.find((b) => b.id === r.id);
        const control = analysis.controls.find((c) => c.id === r.id);
        return (
          <div className={styles.card} id={"check-" + r.id} key={r.id}>
            <h3>{checkText[r.id].title}</h3>
            {control?.citations.map((c, i) => (
              <blockquote key={i}>
                “{c.quote.replace(/^§[\d.]+\s*/, "")}”
                <cite>
                  {c.file}, line {c.line}
                </cite>
              </blockquote>
            ))}
            <p>
              Evidence from {control.needs.map(systemName).join(", ")} ·{" "}
              {r.checked.toLocaleString()} records checked
            </p>
            {r.missing.length > 0 && (
              <p data-tone="warning">Not checked: {r.missing.map(systemName).join(", ")} was not connected.</p>
            )}
            {(before?.findings ?? []).map((f) => {
              const stillOpen = r.findings.includes(f);
              return (
                <p key={f}>
                  <span data-tone={stillOpen ? "critical" : "passing"}>
                    {stillOpen ? "Open" : "Fixed and verified"}
                  </span>{" "}
                  · {r.id === "database" || r.id === "identity"
                    ? leaver.name + " · " + accessText[sourceOf(f)]
                    : describe(f).title}
                </p>
              );
            })}
            {r.unknown.map((f) => (
              <p key={f}>
                <span data-tone="warning">Needs information</span> · {describe(f).title}
              </p>
            ))}
            {!before?.findings.length && !r.unknown.length && !r.missing.length && (
              <p data-tone="passing">Passed. No problems found.</p>
            )}
          </div>
        );
      })}
      <div className={styles.card}>
        <h3>Laptop data scan</h3>
        <p>
          {laptopScan.device} ({laptopScan.owner}): {laptopScan.confirmed.map(([k, n]) => n + " " + k).join(" and ")} confirmed in one file;{" "}
          {laptopScan.toReview.map(([k, n]) => n + " " + k).join(", ")} to review. Counts only; values never left the laptop.
        </p>
      </div>
      <Coverage latest={latest} />
      {history.length > 0 && <History items={history} />}
      <Signature data={data} />
      <p className={styles.actions + " " + styles.noPrint}>
        <button disabled={busy} onClick={() => act([["reset"]], "overview")}>
          Start a new audit
        </button>
      </p>
    </>
  );
}

// SOC 2, ISO 27001, PCI DSS and DPDP controls, with a status computed from this audit's results.
function Coverage({ latest }) {
  const state = (ids) => {
    const rs = latest.filter((r) => ids.includes(r.id));
    if (rs.some((r) => r.findings.length)) return ["Gap", "critical"];
    if (rs.some((r) => r.unknown.length || r.missing.length)) return ["Not fully assessed", "warning"];
    return ["Supported", "passing"];
  };
  return (
    <div className={styles.card}>
      <h3>Framework coverage</h3>
      <table className={styles.table}>
        <thead><tr><th>Framework</th><th>Control</th><th>Status</th></tr></thead>
        <tbody>
          {frameworkMap.map(([fw, id, title, checks]) => {
            const [label, tone] = state(checks);
            return (
              <tr key={fw + id}>
                <td>{fw}</td>
                <td>{id} · {title}</td>
                <td data-tone={tone}>{label}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className={styles.note}>Mapping suggested by ComplyOS; confirm it with your auditor. A control is supported only when its evidence shows no open problem.</p>
    </div>
  );
}

// A real SHA-256 fingerprint of this report's data, and the signature details an auditor checks.
function Signature({ data }) {
  const [hash, setHash] = useState("");
  useEffect(() => {
    const body = JSON.stringify({ latest: data.latest, baseline: data.baseline, history: data.history, verifiedAt: data.verifiedAt });
    crypto.subtle?.digest("SHA-256", new TextEncoder().encode(body)).then((b) =>
      setHash([...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("")),
    );
  }, [data]);
  return (
    <div className={styles.card}>
      <h3>Signature and evidence</h3>
      <p>
        The PDF is signed with Ed25519 (key <code>3f9a2c71b04e5d18</code>) and listed in the report register. Changing even one byte
        makes verification fail. Auditors can check it offline with the public key.
      </p>
      <p>
        Evidence fingerprint (SHA-256): <code style={{ wordBreak: "break-all" }}>{hash || "…"}</code>
      </p>
      <p className={styles.note}>Every piece of evidence and every decision is also sealed in a tamper-evident vault.</p>
    </div>
  );
}

function exportAudit(data) {
  const { scope, analysis, auditAt, baseline, latest, history, verifiedAt } = data;
  download("northstar-audit-report.json", {
    company,
    scope,
    analysis,
    auditAt,
    baseline,
    latest,
    history,
    verifiedAt,
  });
}

const titles = {
  overview: "Can we prove we follow our own security rules?",
  policies: "Step 1 · Company policies",
  plan: "Step 2 · The audit plan",
  audit: "Step 3 · Run the audit",
  findings: "Step 4 · What we found",
  fix: "Step 5 · Fix it and prove it",
  report: "Step 6 · Audit report",
};

export default function Session({ screen }) {
  const [data, setData] = useState(null);
  const [scope, setScope] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [log, setLog] = useState([]);

  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const value = await response.json();
        setData(value);
        setScope(value.latest ? value.scope : value.requested);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("ComplyOS could not load. Reload the page to try again.");
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (data && window.location.hash.startsWith("#check-"))
      document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, [data]);

  // Runs one or more server actions in order, then optionally moves to another step.
  async function act(commands, destination, delay = 0) {
    setBusy(true);
    setError("");
    try {
      let current = data;
      if (delay) await wait(delay);
      for (const [action, payload = {}] of commands) {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, revision: current.revision, ...payload }),
        });
        const value = await response.json();
        if (!response.ok) throw Error(value.error);
        current = value;
        setData(value);
        setScope(value.latest ? value.scope : value.requested);
      }
      if (destination) window.location.assign(demoLink(destination));
      else setBusy(false);
    } catch (err) {
      setError(err.message || "Something went wrong. Reload and try again.");
      setBusy(false);
    }
  }

  async function upload(files) {
    if (!files.length) return;
    if (
      files.length > 8 ||
      files.some((file) => file.size > 65536 || !/\.(txt|md)$/i.test(file.name))
    ) {
      setError("Choose up to eight .txt or .md files, each at most 64 KB.");
      return;
    }
    try {
      const docs = await Promise.all(
        files.map(async (file) => ({ name: file.name, text: await file.text() })),
      );
      await act([["documents", { docs }]], "policies");
    } catch {
      setError("Could not read the selected documents.");
    }
  }

  const props = { data, busy, act, scope, setScope, log, setLog, upload };
  const Screen = { overview: Start, policies: Policies, plan: Plan, audit: Audit, findings: Findings, fix: Fix, report: Report }[screen];

  return (
    <main className={styles.workspace}>
      <p className={styles.company}>
        {company}
      </p>
      <h1>{titles[screen]}</h1>
      {screen !== "overview" && <Stepper screen={screen} />}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {data ? <Screen {...props} /> : !error && <p role="status">Loading…</p>}
      {data && screen !== "overview" && screen !== "report" && (
        <Next screen={screen} data={data} />
      )}
    </main>
  );
}

function Next({ screen, data }) {
  const i = demoSteps.findIndex(([id]) => id === screen);
  const prev = i > 0 ? demoSteps[i - 1] : ["overview", "Start"];
  return (
    <p className={styles.pager + " " + styles.noPrint}>
      <a href={demoLink(prev[0])}>← {prev[1]}</a>
      {currentStep(data) !== screen && i >= 0 && demoSteps.findIndex(([id]) => id === currentStep(data)) > i && (
        <a href={demoLink(demoSteps[i + 1][0])}>{demoSteps[i + 1][1]} →</a>
      )}
    </p>
  );
}
