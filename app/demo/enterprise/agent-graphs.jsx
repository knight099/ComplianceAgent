import { ArrowDown, ArrowRight, GitBranch } from "lucide-react";
import { sources } from "../../../lib/demo-enterprise.mjs";
import { demoLink } from "./screens";
import { Panel } from "../../ui/workspace";
import styles from "./agent-graphs.module.css";

const explanations = {
  database: [
    "Payroll after offboarding",
    "Match the HR termination to the database role, then check whether that role can still read payroll.",
    "Ask Identity Operations to review removal of the listed grant.",
  ],
  identity: [
    "Access across systems",
    "Match the former employee to directory, cloud and repository access. Check the approval records for exceptions.",
    "Ask Identity Operations to review the listed grants.",
  ],
  sharing: [
    "A file anyone can open",
    "Check whether a file contains personal-data patterns and whether its link is public.",
    "Ask the Microsoft 365 administrator to restrict the link and check it again.",
  ],
  laptops: [
    "Encryption on managed laptops",
    "Compare each laptop’s encryption setting with the policy. A missing setting leaves that laptop unassessed.",
    "Ask the endpoint administrator to enable encryption where disabled and refresh missing device evidence.",
  ],
};

export function AgentFlow({ data }) {
  const { analysis, latest, scope, status, targets, verifiedAt, agent } = data;
  const stages = [
    [
      "Read policies",
      analysis
        ? analysis.documents.length + " documents read"
        : "Waiting for documents",
      Boolean(analysis),
    ],
    [
      "Plan checks",
      agent.checks.length + " checks proposed",
      Boolean(analysis),
    ],
    [
      "Collect evidence",
      latest
        ? scope.length + " sources authorized"
        : "Waiting for source approval",
      Boolean(latest),
    ],
    [
      "Recommend action",
      latest
        ? agent.checks.filter((check) => check.status === "Needs action")
            .length + " checks need action"
        : "Waiting for results",
      Boolean(latest),
    ],
    [
      "Verify removal",
      verifiedAt
        ? "Approved grants gone"
        : !targets.length
          ? "No removal scheduled"
          : status === "partial"
            ? "Payroll retry required"
            : "Awaiting approved changes",
      Boolean(verifiedAt),
    ],
  ];
  return (
    <Panel title="Audit agent activity">
      <ol className={styles.flow} aria-label="Audit agent activity">
        {stages.map(([title, detail, done], index) => (
          <li key={title}>
            {index > 0 && (
              <ArrowRight
                className={styles.arrow}
                size={16}
                aria-hidden="true"
              />
            )}
            <div className={styles.node} data-complete={done}>
              <strong>{title}</strong>
              <span>{detail}</span>
            </div>
          </li>
        ))}
      </ol>
      <p>
        Simulated agent · read-only audit. Access changes require a separate
        approval.
      </p>
    </Panel>
  );
}

export function EvidenceExamples({ data }) {
  if (!data.analysis?.controls.length) return null;
  return (
    <Panel title="How the agent reached each result">
      {data.analysis.controls.map((control) => {
        const [title, rule, followUp] = explanations[control.id];
        const execution = data.agent.checks.find(
          (check) => check.id === control.id,
        );
        const result = data.latest?.find((item) => item.id === control.id);
        return (
          <article key={control.id}>
            <h3>{title}</h3>
            <ol
              className={styles.evidenceFlow}
              aria-label={title + " evidence chain"}
            >
              <li className={styles.node}>
                <strong>Policy</strong>
                <span>{rule}</span>
                {control.citations[0] && (
                  <small>
                    {control.citations[0].file} · line{" "}
                    {control.citations[0].line}
                  </small>
                )}
              </li>
              <li className={styles.node}>
                <strong>Evidence</strong>
                <span>{control.needs.map((id) => sources[id]).join(", ")}</span>
                {result?.missing.length > 0 && (
                  <small>
                    Missing {result.missing.map((id) => sources[id]).join(", ")}
                  </small>
                )}
                {execution.records > 0 && (
                  <small>
                    {execution.records.toLocaleString()} records checked
                  </small>
                )}
              </li>
              <li className={styles.node}>
                <strong>{execution.status}</strong>
                {result ? (
                  <>
                    {[...result.findings, ...result.unknown].map((item) => (
                      <span key={item}>{item}</span>
                    ))}
                    {!result.findings.length && !result.unknown.length && (
                      <span>
                        {result.missing.length
                          ? "Check paused until evidence is available."
                          : "No open finding in this check."}
                      </span>
                    )}
                  </>
                ) : (
                  <span>Run the audit to see the result.</span>
                )}
              </li>
            </ol>
            {result?.missing.length > 0 ? (
              <p>
                <strong>Next step</strong> · Collect evidence from the missing
                sources.
              </p>
            ) : result?.findings.length > 0 ? (
              <p>
                <strong>Next step</strong> · {followUp}
              </p>
            ) : result?.unknown.length > 0 ? (
              <p>
                <strong>Next step</strong> · Refresh the missing device
                evidence.
              </p>
            ) : null}
            {result && (
              <a href={demoLink("reports") + "#check-" + control.id}>
                Open the report evidence →
              </a>
            )}
          </article>
        );
      })}
    </Panel>
  );
}

export function AccessMap({ data }) {
  return (
    <Panel title="Employee access map">
      {data.targets.length ? (
        <div className={styles.map}>
          <div className={styles.node}>
            <strong>EMP104</strong>
            <span>Former employee · HR directory</span>
          </div>
          <ArrowDown size={18} aria-hidden="true" />
          <ul className={styles.branches}>
            {data.targets.map((id) => {
              const grant = data.grants.find((item) => item.source === id);
              return (
                <li
                  className={styles.node}
                  key={id}
                  data-complete={Boolean(data.verifiedAt)}
                >
                  <strong>
                    <GitBranch size={15} aria-hidden="true" /> {sources[id]}
                  </strong>
                  {grant && <span>{grant.target}</span>}
                  <small>
                    {grant
                      ? "Access still active"
                      : data.verifiedAt
                        ? "Removal verified"
                        : "Removed · awaiting verification"}
                  </small>
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <p>
          Access paths appear when the audit finds grants that require review.
        </p>
      )}
    </Panel>
  );
}
