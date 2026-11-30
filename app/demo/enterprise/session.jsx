"use client";
import { useState } from "react";
import {
  checks,
  documents,
  inspect,
  inventory,
  planFor,
  sources,
} from "../../../lib/demo-enterprise.mjs";
import styles from "../audit.module.css";

const stages = [
  "Policy library",
  "Audit plan",
  "Connections",
  "Findings",
  "Remediation",
  "Evidence report",
];
const actionLabels = [
  "Propose scoped removal",
  "Approve as security officer",
  "Execute approved removal",
  "Retry unavailable source",
  "Collect verification evidence",
];
function Workspace({ reset }) {
  const [step, go] = useState(0),
    [docs, setDocs] = useState(documents),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false);
  const [scope, setScope] = useState([]),
    [data, setData] = useState(inventory),
    [history, record] = useState([]),
    [baseline, setBaseline] = useState([]);
  const plan = planFor(docs),
    needed = [...new Set(plan.flatMap((c) => checks[c.id].needs))];
  const results = inspect(data, plan, scope);
  const grantSources = baseline
    .filter((r) => ["database", "identity"].includes(r.id) && r.findings.length)
    .flatMap((r) =>
      r.id === "database" ? ["pg"] : ["entra", "aws", "github"],
    );
  const stage = history.length;
  async function upload(files) {
    if (!files.length) return;
    if (
      files.length > 8 ||
      files.some((f) => f.size > 65536 || !/\.(txt|md)$/i.test(f.name))
    ) {
      setError(
        "Choose up to eight TXT or Markdown documents under 64 KiB each.",
      );
      return;
    }
    setLoading(true);
    try {
      setDocs(
        await Promise.all(
          files.map(async (f) => ({ name: f.name, text: await f.text() })),
        ),
      );
      setError("");
    } catch {
      setError("Could not read the documents.");
    } finally {
      setLoading(false);
    }
  }
  function advance() {
    let event;
    if (stage === 0)
      event = "Investigator proposed removing EMP104’s scoped access.";
    if (stage === 1) event = "Security officer approved the scoped proposal.";
    if (stage === 2 || stage === 3) {
      const selected = grantSources.filter((s) =>
        stage === 2 ? s !== "pg" : s === "pg",
      );
      setData({
        ...data,
        grants: data.grants.filter(
          (g) => g.employee !== "EMP104" || !selected.includes(g.source),
        ),
      });
      event =
        stage === 2 && grantSources.includes("pg")
          ? "Execution incomplete · payroll connector unavailable."
          : "Execution completed for available approved targets.";
    }
    if (stage === 4 || (stage === 3 && !grantSources.includes("pg"))) {
      const remaining = results
        .filter((r) => r.id === "identity" || r.id === "database")
        .flatMap((r) => r.findings);
      event = remaining.length
        ? "Verification found remaining access."
        : "Verification collector rechecked scoped grants · verified closed.";
    }
    record([
      ...history,
      {
        actor: [
          "Investigator",
          "Security officer",
          "Executor",
          "Relay",
          "Verification collector",
        ][stage === 3 && !grantSources.includes("pg") ? 4 : stage],
        event,
        time: new Date().toISOString(),
      },
    ]);
  }
  const verified = history.some((h) => h.event.includes("verified closed"));
  function exportReport() {
    const report = {
      mode: "simulation",
      organization: "Northstar Finance",
      scope: scope.map((s) => sources[s]),
      baseline,
      latest: results,
      history,
      verified,
    };
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "northstar-simulated-audit.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function outcomes(rows) {
    return rows.map((r) => (
      <article key={r.id}>
        <h3>{r.title}</h3>
        <p>{r.citations.join(" · ")}</p>
        {r.missing.length ? (
          <p>Unknown · missing {r.missing.map((s) => sources[s]).join(", ")}</p>
        ) : (
          <>
            <p>
              {r.checked} records checked · {r.findings.length} findings ·{" "}
              {r.unknown.length} unknown
            </p>
            <ul>
              {[...r.findings, ...r.unknown].map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </>
        )}
      </article>
    ));
  }
  return (
    <main className={styles.workspace}>
      <header>
        <strong>ComplyOS</strong>
        <span>Northstar Finance · simulated workspace</span>
      </header>
      <p>
        Step {step + 1} of 6 · {stages[step]}
      </p>
      <progress aria-label="Presentation progress" max="6" value={step + 1} />
      <h1>{stages[step]}</h1>
      {step === 0 && (
        <section>
          <h2>Company SOPs and privacy controls</h2>
          <p>
            The sample organization has {data.people.length.toLocaleString()}{" "}
            employees, {data.files.length} files and {data.devices.length}{" "}
            managed laptops. All accounts, approvals and source records are
            simulated.
          </p>
          {docs.map((d, i) => (
            <details key={i}>
              <summary>{d.name}</summary>
              <p>{d.text}</p>
            </details>
          ))}
          <p>
            <label>
              Replace with TXT or Markdown extracts{" "}
              <input
                type="file"
                accept=".txt,.md"
                multiple
                onChange={(e) => upload(Array.from(e.target.files))}
              />
            </label>
          </p>
          <p role="status">
            {error ||
              (!plan.length
                ? "No supported checks matched these extracts."
                : "")}
          </p>
          <button disabled={loading || !plan.length} onClick={() => go(1)}>
            Generate audit plan
          </button>
        </section>
      )}
      {step === 1 && (
        <section>
          <h2>Simulated AI planner</h2>
          {plan.map((c) => (
            <article key={c.id}>
              <h3>{checks[c.id].title}</h3>
              <p>
                {c.citations.map((x) => x.file + " L" + x.line).join(" · ")}
              </p>
              <p>
                Evidence requested ·{" "}
                {checks[c.id].needs.map((s) => sources[s]).join(", ")}
              </p>
            </article>
          ))}
          <button onClick={() => go(2)}>Review requested connections</button>
        </section>
      )}
      {step === 2 && (
        <section>
          <h2>Authorize mock sources</h2>
          <button onClick={() => setScope(needed)}>
            Select all requested sources
          </button>
          {needed.map((s) => (
            <p key={s}>
              <label>
                <input
                  type="checkbox"
                  checked={scope.includes(s)}
                  onChange={() =>
                    setScope(
                      scope.includes(s)
                        ? scope.filter((k) => k !== s)
                        : [...scope, s],
                    )
                  }
                />{" "}
                {sources[s]}
              </label>
            </p>
          ))}
          <button
            disabled={!scope.length}
            onClick={() => {
              setBaseline(results);
              go(3);
            }}
          >
            Run scoped audit
          </button>
        </section>
      )}
      {step === 3 && (
        <section>
          {outcomes(baseline)}
          <button onClick={() => go(grantSources.length ? 4 : 5)}>
            {grantSources.length
              ? "Investigate offboarding"
              : "Open evidence report"}
          </button>
        </section>
      )}
      {step === 4 && (
        <section>
          <h2>EMP104 · retained access after termination</h2>
          <p>
            Approved scope candidate ·{" "}
            {grantSources.map((s) => sources[s]).join(", ")}
          </p>
          <p>
            {data.grants.filter((g) => grantSources.includes(g.source)).length}{" "}
            remaining modeled access paths
          </p>
          <ol>
            {history.map((h) => (
              <li key={h.time}>{h.event}</li>
            ))}
          </ol>
          {verified ? (
            <button onClick={() => go(5)}>Open evidence report</button>
          ) : (
            <button onClick={advance}>
              {
                actionLabels[
                  stage === 3 && !grantSources.includes("pg") ? 4 : stage
                ]
              }
            </button>
          )}
        </section>
      )}
      {step === 5 && (
        <section>
          <h2>Audit evidence and handoff</h2>
          {outcomes(results)}
          <p>
            {verified
              ? "Offboarding closure independently verified in the simulation."
              : "No verified offboarding closure in this run."}
          </p>
          {results.some((r) => r.id === "sharing" && r.findings.length > 0) && (
            <p>
              Microsoft 365 administrator · restrict the public link and recheck
              sharing.
            </p>
          )}
          {results.some((r) => r.id === "laptops" && r.findings.length > 0) && (
            <p>
              Endpoint administrator · enable encryption and refresh missing
              device evidence.
            </p>
          )}
          <button onClick={exportReport}>
            Download before-and-after report
          </button>
        </section>
      )}
      <button onClick={reset}>Restart simulation</button>
    </main>
  );
}
export default function Session() {
  const [run, setRun] = useState(0);
  return <Workspace key={run} reset={() => setRun(run + 1)} />;
}
