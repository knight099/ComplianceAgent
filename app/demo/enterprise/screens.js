// The presentation is one linear story. Each step is a page the presenter walks through in order.
export const demoSteps = [
  ["policies", "Company policies"],
  ["plan", "Audit plan"],
  ["audit", "Run the audit"],
  ["findings", "Findings"],
  ["fix", "Fix and verify"],
  ["report", "Report"],
];

export const demoScreens = { overview: "Start", ...Object.fromEntries(demoSteps) };

// Older links (bookmarks, real-app sidebar) map onto the new steps.
const legacy = {
  regulations: "policies",
  copilot: "plan",
  integrations: "audit",
  operations: "findings",
  incidents: "findings",
  alerts: "findings",
  graph: "fix",
  remediation: "fix",
  evidence: "report",
  reports: "report",
};

// Clean addresses shown in the browser during a presentation; proxy.js serves them from /demo/enterprise.
export const presentationBase = "/audits";

export function demoLink(screen) {
  const id = legacy[screen] ?? screen;
  return presentationBase + (id === "overview" || !demoScreens[id] ? "" : "/" + id);
}
