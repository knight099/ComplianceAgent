"use client";
import { useEffect, useState } from "react";
import { sources } from "../../../lib/demo-enterprise.mjs";
import { actions } from "../../../lib/demo-workspace.mjs";
import { Metric, Panel } from "../../ui/workspace";
import { demoLink, demoScreens } from "./screens";
import styles from "../audit.module.css";
import layout from "../../ui/workspace.module.css";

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
        setScope(value.scope);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("The mock workspace is unavailable. Reload to retry.");
      });
    return () => controller.abort();
  }, []);
  async function submit(action, payload = {}, destination) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, revision: data.revision, ...payload }),
      });
      const value = await response.json();
      if (!response.ok) throw Error(value.error);
      setData(value);
      setScope(value.scope);
      if (destination) window.location.assign(demoLink(destination));
    } catch (err) {
      setError(err.message || "Could not update the mock workspace.");
    } finally {
      setBusy(false);
    }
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
    data && renderScreen(screen, data, scope, setScope, busy, submit, upload);
  return (
    <main className={styles.workspace}>
      <p>Northstar Finance · simulated workspace</p>
      <h1>{demoScreens[screen] ?? "Demo workspace"}</h1>
      {error && <p role="alert">{error}</p>}
      {content || (!error && <p role="status">Loading demo workspace…</p>)}
    </main>
  );
}

function renderScreen(screen, data, scope, setScope, busy, submit, upload) {
  const {
    analysis,
    counts,
    history,
    latest,
    requested,
    status,
    targets,
    verifiedAt,
  } = data;
  const findings =
    latest?.reduce((total, row) => total + row.findings.length, 0) ?? "—";
  const gaps =
    latest?.reduce(
      (total, row) =>
        total + row.unknown.length + Number(row.missing.length > 0),
      0,
    ) ?? "—";
  const payrollUnavailable = status === "partial";
  const evidenceReport = {
    mode: "simulation",
    scope: data.scope,
    analysis,
    auditAt: data.auditAt,
    baseline: data.baseline,
    latest,
    history,
    verifiedAt,
  };

  switch (screen) {
    case "overview":
      return (
        <>
          <div className={layout.metrics}>
            <Metric label="Employees" value={counts.people.toLocaleString()} />
            <Metric label="Files" value={counts.files} />
            <Metric label="Managed laptops" value={counts.devices} />
            <Metric
              label="Open findings"
              value={findings}
              tone={findings > 0 ? "warning" : "neutral"}
            />
          </div>
          <Panel title="Audit walkthrough">
            <p>
              {latest
                ? findings + " open findings · " + gaps + " unknown results"
                : "Begin with the company policies and privacy controls."}
            </p>
            <a
              href={demoLink(
                latest ? "incidents" : analysis ? "copilot" : "policies",
              )}
            >
              Continue walkthrough →
            </a>
          </Panel>
        </>
      );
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
          {analysis ? (
            <a href={demoLink("copilot")}>Open document analysis →</a>
          ) : (
            <button
              disabled={busy}
              onClick={() => submit("analyze", {}, "copilot")}
            >
              Analyze documents
            </button>
          )}
        </Panel>
      );
    case "copilot":
      return (
        <>
          <DocumentReport analysis={analysis} />
          {analysis?.controls.length > 0 && (
            <p>
              <a href={demoLink("integrations")}>
                Review requested connections →
              </a>
            </p>
          )}
        </>
      );
    case "integrations":
      return (
        <Panel title="Evidence connections">
          {!analysis && <p>Analyze documents to request evidence sources.</p>}
          {analysis && !latest && !!requested.length && (
            <button disabled={busy} onClick={() => setScope(requested)}>
              Select all requested sources
            </button>
          )}
          {Object.entries(sources).map(([id, name]) => (
            <article key={id}>
              <label>
                <input
                  type="checkbox"
                  checked={scope.includes(id)}
                  disabled={busy || Boolean(latest) || !requested.includes(id)}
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
          {latest ? (
            <a href={demoLink("incidents")}>Open audit findings →</a>
          ) : (
            <button
              disabled={busy || !scope.length}
              onClick={() => submit("audit", { scope }, "incidents")}
            >
              Run scoped audit
            </button>
          )}
        </Panel>
      );
    case "operations":
    case "incidents":
      return (
        <Panel title="Scoped audit findings">
          <Outcomes rows={latest} />
          {targets.length > 0 && (
            <p>
              <a href={demoLink("graph")}>Trace access paths →</a> ·{" "}
              <a href={demoLink("remediation")}>Open remediation →</a>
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
              <p>
                EMP104 · {names(targets)} · {status}
              </p>
              <p>
                {
                  data.grants.filter((grant) => targets.includes(grant.source))
                    .length
                }{" "}
                remaining modeled access paths
              </p>
              <ol>
                {history.map((entry, index) => (
                  <li key={index}>
                    {entry.actor} · {entry.event}
                  </li>
                ))}
              </ol>
              {actions[status] && (
                <button disabled={busy} onClick={() => submit("remediate")}>
                  {actions[status][2]}
                </button>
              )}
              {verifiedAt && (
                <a href={demoLink("reports")}>Open verified report →</a>
              )}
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
          <DocumentReport analysis={analysis} />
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
                <button
                  onClick={() =>
                    download("northstar-simulated-audit.json", evidenceReport)
                  }
                >
                  Download before-and-after report
                </button>
              </>
            )}
          </Panel>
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
