import { agentReview } from "./demo-agent.mjs";
import {
  checks,
  documents,
  inspect,
  inventory,
  planFor,
} from "./demo-enterprise.mjs";

export const actions = {
  ready: ["proposed", "Investigator", "Propose scoped removal"],
  proposed: ["approved", "Security officer", "Approve as security officer"],
  approved: ["executed", "Executor", "Execute approved removal"],
  partial: ["executed", "Relay", "Retry PostgreSQL"],
  executed: [
    "verified",
    "Verification collector",
    "Collect verification evidence",
  ],
};

export function freshDemo() {
  return {
    docs: documents,
    analysis: null,
    scope: [],
    baseline: null,
    removed: [],
    status: "ready",
    history: [],
    auditAt: null,
    verifiedAt: null,
    linkStatus: null,
    revision: 0,
  };
}

export function sampleDemo(now = new Date().toISOString()) {
  const analyzed = changeDemo(freshDemo(), { action: "analyze" }, now);
  const scope = demoView(analyzed).requested;
  return changeDemo(analyzed, { action: "audit", scope }, now);
}

export function demoView(state) {
  const { people, files: allFiles, devices, grants, exceptions } = inventory();
  // Once the public-link removal is approved, the file is no longer shared with anyone.
  const files = ["approved", "verified"].includes(state.linkStatus)
    ? allFiles.map((f) => (f.link === "anyone" ? { ...f, link: "organization" } : f))
    : allFiles;
  const data = {
    people,
    files,
    devices,
    exceptions,
    grants: grants.filter((grant) => !state.removed.includes(grant.source)),
  };
  const plan = state.analysis?.controls ?? [];
  const requested = [
    ...new Set(plan.flatMap((control) => checks[control.id].needs)),
  ];
  const targets =
    state.baseline
      ?.filter((result) => result.findings.length > 0)
      .flatMap((result) =>
        result.id === "database"
          ? ["pg"]
          : result.id === "identity"
            ? ["entra", "aws", "github"]
            : [],
      ) ?? [];
  const latest = state.baseline ? inspect(data, plan, state.scope) : null;
  return {
    ...state,
    requested,
    targets,
    grants: data.grants,
    counts: {
      people: people.length,
      files: files.length,
      devices: devices.length,
    },
    latest,
    agent: agentReview(state.analysis, latest, state.scope),
  };
}

export function changeDemo(state, command, now = new Date().toISOString()) {
  if (command.action === "reset") return freshDemo();
  if (command.action === "new-audit")
    return { ...freshDemo(), docs: state.docs };
  if (command.action === "documents") {
    const { docs } = command;
    if (
      !Array.isArray(docs) ||
      !docs.length ||
      docs.length > 8 ||
      !docs.every(
        (doc) =>
          typeof doc?.name === "string" &&
          doc.name.length <= 240 &&
          /\.(txt|md)$/i.test(doc.name) &&
          typeof doc.text === "string" &&
          doc.text.length <= 65536,
      )
    )
      return null;
    return { ...freshDemo(), docs };
  }
  if (command.action === "analyze" && !state.analysis) {
    const controls = planFor(state.docs).map((item) => ({
      ...item,
      ...checks[item.id],
    }));
    const matched = new Set(
      controls.flatMap((control) =>
        control.citations.map((c) =>
          JSON.stringify([c.file, c.line, c.quote.trim()]),
        ),
      ),
    );
    const unmatched = state.docs.flatMap((doc) =>
      doc.text
        .split(/\r?\n/)
        .flatMap((line, index) =>
          line.trim() &&
          !matched.has(JSON.stringify([doc.name, index + 1, line.trim()]))
            ? [{ file: doc.name, line: index + 1 }]
            : [],
        ),
    );
    const analysis = {
      agent: "Policy analysis agent",
      analyzedAt: now,
      documents: state.docs.map((doc) => doc.name),
      controls,
      unmatched,
      review:
        "Review control applicability and evidence scope before authorizing collection.",
    };
    return { ...state, analysis };
  }
  const view = demoView(state);
  if (command.action === "audit" && state.analysis && !state.baseline) {
    if (
      !Array.isArray(command.scope) ||
      !command.scope.length ||
      !command.scope.every((source) => view.requested.includes(source))
    )
      return null;
    const next = { ...state, scope: [...new Set(command.scope)] };
    return {
      ...next,
      auditAt: now,
      baseline: inspect(inventory(), view.analysis.controls, next.scope),
    };
  }
  // Public link on a file with personal data: request, second-person approval (the link is
  // removed), then a re-scan that confirms it.
  if (command.action === "fix-link" && state.baseline) {
    const steps = { null: ["requested", "Investigator", "Request removal of the public link"],
      requested: ["approved", "Security officer", "Approve link removal"],
      approved: ["verified", "Verification collector", "Re-scan confirmed the file is no longer public"] };
    const step = steps[state.linkStatus];
    if (!step || !view.baseline.some((r) => r.id === "sharing" && r.findings.length)) return null;
    const [linkStatus, actor, event] = step;
    return { ...state, linkStatus, history: [...state.history, { actor, event, time: now }] };
  }
  if (
    command.action !== "remediate" ||
    !view.targets.length ||
    !Object.hasOwn(actions, state.status)
  )
    return null;
  let [status, actor, label] = actions[state.status];
  let removed = state.removed;
  if (status === "executed") {
    if (state.status === "approved" && view.targets.includes("pg"))
      status = "partial";
    removed = view.targets.filter(
      (source) => status !== "partial" || source !== "pg",
    );
  }
  if (
    status === "verified" &&
    view.latest.some(
      (result) =>
        ["database", "identity"].includes(result.id) && result.findings.length,
    )
  )
    return null;
  const event =
    status === "partial"
      ? "Payroll connector unavailable. Other approved revocations completed."
      : status === "verified"
        ? "Read-only collector confirmed the approved grants were removed."
        : label;
  return {
    ...state,
    status,
    removed,
    verifiedAt: status === "verified" ? now : null,
    history: [...state.history, { actor, event, time: now }],
  };
}
