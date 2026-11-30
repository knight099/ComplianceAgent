"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ShieldCheck,
  LayoutGrid,
  ShieldAlert,
  Network,
  BookOpen,
  FileCheck,
  Workflow,
  Plug,
  Server,
  Archive,
  ChartColumn,
  Bot,
  Settings,
  Bell,
  CircleUserRound,
} from "lucide-react";
import { demoLink, demoSteps } from "../demo/enterprise/screens";
import styles from "./workspace.module.css";

const labels = {
  overview: "Overview",
  audit: "Audit",
  people: "People",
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

const navigation = [
  ["overview", LayoutGrid, "/"],
  ["audit", Workflow, "/audit"],
  ["people", CircleUserRound, "/leavers"],
  ["operations", Server, "/operations"],
  ["incidents", ShieldAlert, "/operations#access-incidents"],
  ["alerts", ShieldAlert, "/operations#alerts"],
  ["graph", Network, "/operations#personal-data"],
  ["regulations", BookOpen, "/workspace/regulations"],
  ["policies", FileCheck, "/audit-plan"],
  ["remediation", Workflow, "/operations#grant-proposals"],
  ["integrations", Plug, "/operations#health"],
  ["fleet", Server, "/operations#health"],
  ["evidence", Archive, "/operations#personal-data"],
  ["reports", ChartColumn, "/reports"],
  ["copilot", Bot, "/operations#model"],
  ["settings", Settings, "/admin"],
];

export default function Shell({ children, logout, liveDemo, mockDemo }) {
  const path = usePathname();
  const [hash, setHash] = useState("");
  useEffect(() => {
    if (mockDemo) return;
    const sync = () => setHash(window.location.hash);
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, [path, mockDemo]);
  const links = mockDemo
    ? [
        ["Start", LayoutGrid, demoLink("overview")],
        ...demoSteps.map(([id, label], index) => [
          index + 1 + ". " + label,
          [FileCheck, Bot, Plug, ShieldAlert, Workflow, ChartColumn][index],
          demoLink(id),
        ]),
      ]
    : navigation.map(([id, Icon, href]) => [labels[id], Icon, href]);
  if (liveDemo && !mockDemo)
    links.push(["Organization audit", FileCheck, "/demo"]);
  const active = (links.find(
    (link) => link[2] === path + (mockDemo ? "" : hash),
  ) ?? links.find((link) => link[2] === path))?.[0];

  function renderLink([label, Icon, href]) {
    const NavigationLink = href.includes("#") ? "a" : Link;
    return (
      <NavigationLink
        key={label}
        href={href}
        aria-current={
active === label ? "page" : undefined
        }
        title={label}
      >
        <Icon size={18} aria-hidden="true" />
        <span>{label}</span>
      </NavigationLink>
    );
  }

  return (
    <div className={styles.canvas}>
      <header className={styles.topbar}>
        <Link
          href={mockDemo ? demoLink("overview") : "/"}
          className={styles.brand}
        >
          <ShieldCheck aria-hidden="true" />
          ComplyOS
        </Link>
        <div className={styles.tools}>
          {mockDemo && (
            <span className={styles.demoLabel}>Demo · sample data</span>
          )}
          {!mockDemo && logout === "saml" && (
            <form method="post" action="/api/saml/logout"><button type="submit">Sign out</button></form>
          )}
          {!mockDemo && logout && logout !== "saml" && <a href={logout}>Sign out</a>}
          <Link
            href={mockDemo ? demoLink("findings") : "/operations#alerts"}
            aria-label="Collection alerts"
          >
            <Bell size={18} />
          </Link>
          <Link
            href={mockDemo ? demoLink("overview") : "/operations"}
            aria-label="Open operator workspace"
          >
            <CircleUserRound size={22} />
          </Link>
        </div>
      </header>
      <div className={styles.layout}>
        <nav className={styles.navigation} aria-label="Workspace">
          {links.map(renderLink)}
        </nav>
        <div className={styles.content}>{children}</div>
      </div>
    </div>
  );
}
