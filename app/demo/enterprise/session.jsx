"use client";
import { useEffect, useState } from "react";
import { sources } from "../../../lib/demo-enterprise.mjs";
import { actions } from "../../../lib/demo-workspace.mjs";
import { Panel } from "../../ui/workspace";
import { demoLink, demoScreens, demoSteps } from "./screens";
import styles from "../audit.module.css";

const endpoint = "/api/demo/workspace";
const names = (ids) => ids.map((id) => sources[id]).join(", ");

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

function Outcomes({ rows }) {
  if (!rows) return <p>Run a scoped audit to collect findings.</p>;
  return rows.map((row) => (
    <article key={row.id}>
      <h3>{row.title}</h3>
      <p>{row.citations.join(" · ")}</p>
      {row.missing.length ? (
        <p>Unknown · missing {names(row.missing)}</p>
      ) : (
        <>
          <p>
            {row.checked.toLocaleString()} records checked ·{" "}
            {row.findings.length} findings · {row.unknown.length} unknown
          </p>
          <ul>
            {[...row.findings, ...row.unknown].map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </>
      )}
    </article>
  ));
}

function DocumentReport({ analysis }) {
  if (!analysis)
    return (
      <Panel title="Document analysis report">
        <p>
          Analyze the sample documents or upload TXT or Markdown extracts in{" "}
          <a href={demoLink("policies")}>Policies</a>.
        </p>
      </Panel>
    );
  return (
    <Panel title="Document analysis report">
      <p>
        {analysis.agent} · {analysis.documents.length} documents ·{" "}
        {analysis.controls.length} proposed controls
      </p>
      <p>{analysis.review}</p>
      {analysis.controls.map((control) => (
        <article key={control.id}>
          <h3>{control.title}</h3>
          <p>Requested evidence · {names(control.needs)}</p>
          {control.citations.map((citation, index) => (
            <blockquote key={index}>
              <p>{citation.quote}</p>
              <cite>
                {citation.file} · line {citation.line}
              </cite>
            </blockquote>
          ))}
        </article>
      ))}
      {analysis.unmatched.length > 0 && (
        <details>
          <summary>
            {analysis.unmatched.length} lines need manual review
          </summary>
          <ul>
            {analysis.unmatched.map(({ file, line }, index) => (
              <li key={index}>
                {file} · line {line}
              </li>
            ))}
          </ul>
        </details>
      )}
      <button
        onClick={() =>
          download("document-analysis.json", {
            mode: "simulation",
            ...analysis,
          })
        }
      >
        Download document analysis
      </button>
    </Panel>
  );
}

const remediationSteps = {
  ready: [
    "Propose access removal",
    "Review the access paths and propose removing the former employee’s grants.",
  ],
  proposed: [
    "Approve removal",
    "The simulated security officer reviews and approves the proposal.",
  ],
  approved: [
    "Apply approved removal",
    "The simulated executor will attempt each approved change.",
  ],
  partial: [
    "Retry PostgreSQL",
    "PostgreSQL was unavailable. The payroll grant is still active and needs a retry.",
  ],
  executed: [
    "Verify access is gone",
    "The removal ran. Collect fresh evidence before closing the finding.",
  ],
};

function Walkthrough({ screen, data, scope, busy, submit }) {
  const { analysis, latest, targets, status, verifiedAt } = data;
  const next = !analysis
    ? "policies"
    : !latest
      ? analysis.controls.length
        ? "integrations"
        : "copilot"
      : targets.length && !verifiedAt
        ? "remediation"
        : "reports";
  const steps = Object.fromEntries(demoSteps);
  const step = demoSteps.findIndex(([id]) => id === screen);
  let action;
  let description;
  let destination;
  let run;
  let disabled = busy;
  switch (screen) {
    case "policies":
    case "regulations":
      action = analysis ? "Review audit plan" : "Analyze documents";
      description =
        "Start with the loaded policies. You can also replace them with your own TXT or Markdown extracts.";
      if (analysis) destination = "copilot";
      else run = () => submit("analyze", {}, "copilot");
      break;
    case "copilot":
      action = !analysis
        ? "Open policies"
        : analysis.controls.length
          ? "Review evidence sources"
          : "Choose different documents";
      description = analysis?.controls.length
        ? "See which policy lines support each check and what evidence the check needs."
        : "Use the sample policies or documents that describe the controls covered in this demo.";
      destination = analysis?.controls.length ? "integrations" : "policies";
      break;
    case "integrations":
      action = latest
        ? "Review findings"
        : analysis?.controls.length
          ? "Run mock audit"
          : "Open audit plan";
      description = latest
        ? "The audit has collected evidence for the selected sources."
        : analysis?.controls.length
          ? "All requested mock sources are selected by default. Expand the list to change the scope."
          : "Analyze the policies to see which sources the audit needs.";
      if (latest) destination = "incidents";
      else if (!analysis?.controls.length) destination = "copilot";
      else {
        run = () => submit("audit", { scope }, "incidents");
        disabled ||= !scope.length;
      }
      break;
    case "incidents":
    case "operations":
      action = !latest
        ? "Go to audit setup"
        : targets.length && !verifiedAt
          ? "Review access removal"
          : "Open audit report";
      description = latest
        ? "Review retained access, public file sharing and device encryption for the checks in scope."
        : "Select evidence sources and run the audit to see findings.";
      destination = !latest
        ? "integrations"
        : targets.length && !verifiedAt
          ? "remediation"
          : "reports";
      break;
    case "remediation":
      if (targets.length && actions[status]) {
        [action, description] = remediationSteps[status];
        run = () => submit("remediate");
      } else {
        action = latest ? "Open audit report" : "Go to audit setup";
        description = verifiedAt
          ? "Fresh evidence confirmed removal of the approved access paths."
          : "The audit determines which access paths are eligible for remediation.";
        destination = latest ? "reports" : "integrations";
      }
      break;
    case "reports":
      if (latest) {
        action = "Download audit report";
        description =
          "Review initial findings, recorded actions and the latest results before you export.";
        run = () => exportAudit(data);
      } else {
        action = "Continue guided demo";
        description = "Run the audit to generate a report.";
        destination = next;
      }
      break;
    default:
      action = "Return to " + steps[next].toLowerCase();
      destination = next;
  }

  return (
    <section className={styles.walkthrough} aria-label="Guided demo">
      <ol className={styles.steps}>
        {demoSteps.map(([id, label], index) => (
          <li key={id} aria-current={screen === id ? "step" : undefined}>
            {index + 1}. {label}
          </li>
        ))}
      </ol>
      {step >= 0 && (
        <p className={styles.stepLabel}>
          Step {step + 1} of {demoSteps.length}
        </p>
      )}
      {description && <p>{description}</p>}
      {destination ? (
        <a className={styles.primary} href={demoLink(destination)}>
          {action} →
        </a>
      ) : (
        <button className={styles.primary} disabled={disabled} onClick={run}>
          {busy ? "Working…" : action}
        </button>
      )}
    </section>
  );
}

function AuditCase({ data, busy, update }) {
  const { analysis, latest, targets, status, verifiedAt, history } = data;
  const openTargets = data.grants.filter((grant) =>
    targets.includes(grant.source),
  );
  const needsRemoval = targets.length > 0 && !verifiedAt;
  const reportReady = Boolean(latest && !needsRemoval);
  const analysisBlocked = analysis && analysis.controls.length === 0;
  const otherResults = latest?.filter(
    (row) => !["database", "identity"].includes(row.id),
  );
  const otherFindings = otherResults?.flatMap((row) => row.findings) ?? [];
  const coverageGaps =
    latest?.flatMap((row) => [
      ...row.unknown,
      ...(row.missing.length
        ? [row.title + " · missing " + names(row.missing)]
        : []),
    ]) ?? [];
  const phase = !latest ? "check" : needsRemoval ? "fix" : "report";
  let label = "Run audit";
  let heading = "Check what the former employee can still access";
  let description =
    "Run the sample policies against payroll, cloud access, shared files and managed laptops.";
  let perform = () =>
    update(async (send, current) => {
      const planned = current.analysis
        ? current
        : await send(current, "analyze");
      if (planned.requested.length)
        await send(planned, "audit", { scope: planned.requested });
    });

  if (needsRemoval) {
    const retry = status === "partial";
    const verify = retry || status === "executed";
    heading = verify
      ? "Confirm the access is gone"
      : "Approve removal of former employee access";
    label = retry
      ? "Retry and verify"
      : verify
        ? "Verify removal"
        : status === "approved"
          ? "Apply approved removal"
          : "Approve and remove access";
    description = retry
      ? "The payroll connection was temporarily unavailable. Retry that grant and check all approved access again."
      : verify
        ? "Collect fresh evidence to confirm the approved grants were removed."
        : "Review the exact grants below. Approval applies only to EMP104’s listed access.";
    perform = () =>
      update(async (send, current) => {
        let next = current;
        if (next.status === "ready") next = await send(next, "remediate");
        if (next.status === "proposed") next = await send(next, "remediate");
        if (next.status === "approved") await send(next, "remediate");
        else {
          if (next.status === "partial") next = await send(next, "remediate");
          if (next.status === "executed") await send(next, "remediate");
        }
      });
  }

  if (reportReady) {
    heading = verifiedAt
      ? "Former employee access removed and verified"
      : "Audit results ready";
    description =
      "The report records the evidence, decisions and items that still need attention.";
    label = "Download audit report";
    perform = () => exportAudit(data);
  }

  return (
    <>
      <ol className={styles.steps} aria-label="Audit progress">
        {[
          ["check", "Check access"],
          ["fix", "Fix access"],
          ["report", "Report"],
        ].map(([id, text]) => (
          <li key={id} aria-current={phase === id ? "step" : undefined}>
            {text}
          </li>
        ))}
      </ol>
      <section className={styles.walkthrough} aria-labelledby="case-action">
        <h2 id="case-action">{heading}</h2>
        <p>{description}</p>
        {analysisBlocked ? (
          <p>
            The uploaded documents produced no supported checks.{" "}
            <a href={demoLink("policies")}>Choose different policies</a>.
          </p>
        ) : (
          <button className={styles.primary} disabled={busy} onClick={perform}>
            {busy ? "Working…" : label}
          </button>
        )}
        {needsRemoval && (
          <div className={styles.accessList}>
            <h3>
              {openTargets.length}{" "}
              {openTargets.length === 1 ? "access path" : "access paths"} still
              open
            </h3>
            <ul>
              {targets.map((id) => {
                const grant = openTargets.find((item) => item.source === id);
                return (
                  <li key={id}>
                    <strong>{sources[id]}</strong>
                    <span>
                      {grant?.target ?? "Removed · awaiting verification"}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>
      {latest && (
        <Panel title="Still needs attention">
          {otherFindings.length > 0 && (
            <ul>
              {otherFindings.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
          {coverageGaps.length > 0 && (
            <>
              <h3>Missing evidence</h3>
              <ul>
                {coverageGaps.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </>
          )}
          {!otherFindings.length && !coverageGaps.length && (
            <p>No other findings or evidence gaps in this audit.</p>
          )}
        </Panel>
      )}
      <details>
        <summary>Policies and evidence</summary>
        {analysis ? (
          <DocumentReport analysis={analysis} />
        ) : (
          <ul>
            {data.docs.map((doc, index) => (
              <li key={index}>{doc.name}</li>
            ))}
          </ul>
        )}
        {latest && (
          <details>
            <summary>Original audit findings</summary>
            <Outcomes rows={data.baseline} />
          </details>
        )}
        {history.length > 0 && (
          <details>
            <summary>Action history</summary>
            <ol>
              {history.map((item, index) => (
                <li key={index}>
                  {item.actor} · {item.event}
                </li>
              ))}
            </ol>
          </details>
        )}
      </details>
      {reportReady && (
        <p>
          <a href={demoLink("settings")}>Start a new rehearsal →</a>
        </p>
      )}
    </>
  );
}

function exportAudit(data) {
  const { scope, analysis, auditAt, baseline, latest, history, verifiedAt } =
    data;
  download("northstar-simulated-audit.json", {
    mode: "simulation",
    scope,
    analysis,
    auditAt,
    baseline,
    latest,
    history,
    verifiedAt,
  });
}

export default function Session({ screen }) {
  const [data, setData] = useState(null);
  const [scope, setScope] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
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
          setError("The mock workspace is unavailable. Reload to retry.");
      });
    return () => controller.abort();
  }, []);
  async function update(work) {
    setBusy(true);
    setError("");
    async function send(current, action, payload = {}) {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          revision: current.revision,
          ...payload,
        }),
      });
      const value = await response.json();
      if (!response.ok) throw Error(value.error);
      setData(value);
      setScope(value.latest ? value.scope : value.requested);
      return value;
    }
    try {
      await work(send, data);
    } catch (err) {
      setError(err.message || "Could not update the mock workspace.");
    } finally {
      setBusy(false);
    }
  }

  function submit(action, payload = {}, destination) {
    return update(async (send, current) => {
      await send(current, action, payload);
      if (destination) window.location.assign(demoLink(destination));
    });
  }

  async function upload(files) {
    if (!files.length) return;
    if (
      files.length > 8 ||
      files.some((file) => file.size > 65536 || !/\.(txt|md)$/i.test(file.name))
    ) {
      setError(
        "Choose up to eight TXT or Markdown files, each at most 64 KiB.",
      );
      return;
    }
    setBusy(true);
    try {
      const docs = await Promise.all(
        files.map(async (file) => ({
          name: file.name,
          text: await file.text(),
        })),
      );
      await submit("documents", { docs });
    } catch {
      setError("Could not read the selected documents.");
    } finally {
      setBusy(false);
    }
  }

  const content =
    data &&
    (screen === "overview" ? (
      <AuditCase data={data} busy={busy} update={update} />
    ) : (
      renderScreen(screen, data, scope, setScope, busy, submit, upload)
    ));
  return (
    <main className={styles.workspace}>
      <p>Northstar Finance · simulated workspace</p>
      <h1>
        {screen === "overview"
          ? "Employee offboarding audit"
          : (demoScreens[screen] ?? "Demo workspace")}
      </h1>
      {error && <p role="alert">{error}</p>}
      {data && screen !== "overview" && (
        <Walkthrough
          screen={screen}
          data={data}
          scope={scope}
          busy={busy}
          submit={submit}
        />
      )}
      {content || (!error && <p role="status">Loading demo workspace…</p>)}
    </main>
  );
}

function renderScreen(screen, data, scope, setScope, busy, submit, upload) {
  const { analysis, history, latest, requested, status, targets, verifiedAt } =
    data;
  const gaps =
    latest?.reduce(
      (total, row) =>
        total + row.unknown.length + Number(row.missing.length > 0),
      0,
    ) ?? "—";
  const payrollUnavailable = status === "partial";
  switch (screen) {
    case "regulations":
    case "policies":
      return (
        <Panel
          title={
            screen === "regulations"
              ? "Privacy and regulatory extracts"
              : "Policy library"
          }
        >
          {data.docs.map((doc, index) => (
            <details key={index}>
              <summary>{doc.name}</summary>
              <p>{doc.text}</p>
            </details>
          ))}
          <details>
            <summary>Use different documents</summary>
            <p>
              <label>
                Replace documents{" "}
                <input
                  type="file"
                  accept=".txt,.md"
                  multiple
                  disabled={busy}
                  onChange={(event) => upload(Array.from(event.target.files))}
                />
              </label>
            </p>
          </details>
        </Panel>
      );
    case "copilot":
      return <DocumentReport analysis={analysis} />;
    case "integrations":
      return (
        <Panel title="Evidence connections">
          {!analysis && <p>Analyze documents to request evidence sources.</p>}
          <p>
            {scope.length} of {requested.length} requested sources selected
          </p>
          <details>
            <summary>View evidence sources</summary>
            {Object.entries(sources).map(([id, name]) => (
              <article key={id}>
                <label>
                  <input
                    type="checkbox"
                    checked={scope.includes(id)}
                    disabled={
                      busy || Boolean(latest) || !requested.includes(id)
                    }
                    onChange={(event) =>
                      setScope(
                        event.target.checked
                          ? [...scope, id]
                          : scope.filter((source) => source !== id),
                      )
                    }
                  />{" "}
                  {name}
                </label>
                <p>
                  {payrollUnavailable && id === "pg"
                    ? "Temporarily unavailable"
                    : scope.includes(id)
                      ? "Authorized for mock audit"
                      : requested.includes(id)
                        ? "Authorization requested"
                        : "Outside the requested scope"}
                </p>
              </article>
            ))}
          </details>
        </Panel>
      );
    case "operations":
    case "incidents":
      return (
        <Panel title="Scoped audit findings">
          <Outcomes rows={latest} />
          {targets.length > 0 && (
            <p>
              <a href={demoLink("graph")}>Trace access paths →</a>
            </p>
          )}
        </Panel>
      );
    case "alerts":
      return (
        <Panel title="Collection alerts">
          {payrollUnavailable && (
            <p>
              PostgreSQL unavailable during remediation. Retry from Remediation.
            </p>
          )}
          {latest
            ?.filter((row) => row.missing.length)
            .map((row) => (
              <p key={row.id}>
                {row.title} · missing {names(row.missing)}
              </p>
            ))}
          {latest
            ?.flatMap((row) => row.unknown)
            .map((item) => (
              <p key={item}>{item}</p>
            ))}
          {!latest && <p>Collection alerts appear after the audit runs.</p>}
          {latest && !gaps && !payrollUnavailable && (
            <p>No collection alerts.</p>
          )}
        </Panel>
      );
    case "graph":
      return (
        <Panel title="EMP104 access paths">
          {targets.length ? (
            <ul>
              {targets.map((source) => {
                const grant = data.grants.find(
                  (item) => item.source === source,
                );
                return (
                  <li key={source}>
                    EMP104 → {sources[source]} →{" "}
                    {grant?.target ??
                      (verifiedAt
                        ? "Removal verified"
                        : "Removed · awaiting verification")}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p>
              The graph shows access paths observed in the authorized scope.
            </p>
          )}
        </Panel>
      );
    case "fleet":
      return (
        <Panel title="Endpoint fleet">
          <p>{counts.devices} laptops in the simulated Intune inventory.</p>
          <Outcomes
            rows={latest?.filter((row) => row.id === "laptops") ?? null}
          />
        </Panel>
      );
    case "remediation":
      return (
        <Panel title="Offboarding remediation">
          {targets.length ? (
            <>
              <p>Former employee EMP104 · {names(targets)}</p>
              <p>
                {
                  data.grants.filter((grant) => targets.includes(grant.source))
                    .length
                }{" "}
                access paths still open
              </p>
              <ol>
                {history.map((entry, index) => (
                  <li key={index}>
                    {entry.actor} · {entry.event}
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <p>
              Run an audit with offboarding evidence to review available
              actions.
            </p>
          )}
        </Panel>
      );
    case "evidence":
      return (
        <Panel title="Evidence and replay">
          <p>
            {data.auditAt
              ? "Initial collection · " + data.auditAt
              : "Run the audit to capture an initial snapshot."}
          </p>
          {verifiedAt && <p>Verification collection · {verifiedAt}</p>}
          <ol>
            {history.map((entry, index) => (
              <li key={index}>
                {entry.time} · {entry.actor} · {entry.event}
              </li>
            ))}
          </ol>
          {data.baseline && (
            <details>
              <summary>Initial audit snapshot</summary>
              <Outcomes rows={data.baseline} />
            </details>
          )}
        </Panel>
      );
    case "reports":
      return (
        <>
          <Panel title="Audit report">
            <Outcomes rows={latest} />
            {latest && (
              <>
                <p>
                  {verifiedAt
                    ? "Removal verified for the approved offboarding scope."
                    : "Offboarding verification is pending or outside the audited scope."}
                </p>
                {latest.some(
                  (row) => row.id === "sharing" && row.findings.length,
                ) && (
                  <p>
                    Microsoft 365 administrator · restrict the public link and
                    recheck sharing.
                  </p>
                )}
                {latest.some(
                  (row) => row.id === "laptops" && row.findings.length,
                ) && (
                  <p>
                    Endpoint administrator · enable encryption and refresh
                    device evidence.
                  </p>
                )}
              </>
            )}
          </Panel>
          <details>
            <summary>Document analysis and citations</summary>
            <DocumentReport analysis={analysis} />
          </details>
        </>
      );
    case "settings":
      return (
        <Panel title="Presentation settings">
          <p>
            Analysis and connector actions use the local mock workspace. Reset
            starts a fresh rehearsal with the sample documents.
          </p>
          <button
            disabled={busy}
            onClick={() => submit("reset", {}, "overview")}
          >
            Restart simulation
          </button>
        </Panel>
      );
    default:
      return (
        <p>
          <a href={demoLink("overview")}>Return to the demo overview</a>
        </p>
      );
  }
}
