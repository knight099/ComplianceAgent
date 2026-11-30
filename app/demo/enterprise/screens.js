export const demoScreens = {
  overview: "Overview",
  operations: "Operations",
  incidents: "Access incidents",
  alerts: "Collection alerts",
  graph: "Enterprise graph",
  regulations: "Regulations",
  policies: "Policies",
  remediation: "Remediation",
  integrations: "Integrations",
  fleet: "Agent fleet",
  evidence: "Evidence",
  reports: "Reports",
  copilot: "AI Copilot",
  settings: "Settings",
};

export function demoLink(screen) {
  return "/demo/enterprise" + (screen === "overview" ? "" : "/" + screen);
}

export const demoSteps = [
  ["policies", "Read policies"],
  ["copilot", "Review audit plan"],
  ["integrations", "Run audit"],
  ["incidents", "Review findings"],
  ["remediation", "Fix and verify access"],
  ["reports", "Export report"],
];
