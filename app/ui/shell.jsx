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
  Ellipsis,
  Bell,
  CircleUserRound,
} from "lucide-react";
import { demoLink, demoScreens, demoSteps } from "../demo/enterprise/screens";
import styles from "./workspace.module.css";

const navigation = [
  ["overview", LayoutGrid, "/"],
  ["operations", Server, "/operations"],
  ["incidents", ShieldAlert, "/operations#access-incidents"],
  ["alerts", ShieldAlert, "/operations#alerts"],
  ["graph", Network, "/operations#personal-data"],
  ["regulations", BookOpen, "/workspace/regulations"],
  ["policies", FileCheck, "/workspace/policies"],
  ["remediation", Workflow, "/operations#grant-proposals"],
  ["integrations", Plug, "/operations#health"],
  ["fleet", Server, "/operations#health"],
  ["evidence", Archive, "/operations#personal-data"],
  ["reports", ChartColumn, "/reports"],
  ["copilot", Bot, "/operations#model"],
  ["settings", Settings, "/operations#model"],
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
  const links = navigation.map(([id, Icon, href]) => [
    demoScreens[id],
    Icon,
    mockDemo ? demoLink(id) : href,
  ]);
  if (liveDemo && !mockDemo)
    links.push(["Organization audit", FileCheck, "/demo"]);
  const active = (links.find(
    (link) => link[2] === path + (mockDemo ? "" : hash),
  ) ?? links.find((link) => link[2] === path))?.[0];

  const primaryLabels = [
    "Overview",
    ...demoSteps.map(([id]) => demoScreens[id]),
  ];
  const extraLinks = links.filter(([label]) => !primaryLabels.includes(label));

  function renderLink([label, Icon, href]) {
    const NavigationLink = href.includes("#") ? "a" : Link;
    return (
      <NavigationLink
        key={label}
        href={href}
        aria-current={active === label ? "page" : undefined}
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
          {mockDemo && <span className={styles.demoLabel}>Mock workspace</span>}
          {!mockDemo && logout && <a href={logout}>Sign out</a>}
          <Link
            href={mockDemo ? demoLink("alerts") : "/operations#alerts"}
            aria-label="Collection alerts"
          >
            <Bell size={18} />
          </Link>
          <Link
            href={mockDemo ? demoLink("operations") : "/operations"}
            aria-label="Open operator workspace"
          >
            <CircleUserRound size={22} />
          </Link>
        </div>
      </header>
      <div className={styles.layout}>
        <nav className={styles.navigation} aria-label="Workspace">
          {(mockDemo
            ? primaryLabels.map((label) =>
                links.find((link) => link[0] === label),
              )
            : links
          ).map(renderLink)}
          {mockDemo && (
            <details
              className={styles.more}
              open={extraLinks.some(([label]) => label === active) || undefined}
            >
              <summary title="More screens">
                <Ellipsis size={18} aria-hidden="true" />
                <span>More screens</span>
              </summary>
              {extraLinks.map(renderLink)}
            </details>
          )}
        </nav>
        <div className={styles.content}>{children}</div>
      </div>
    </div>
  );
}
