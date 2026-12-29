"use client";
import { useEffect, useRef, useState } from "react";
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
  Laptop,
  ShieldOff,
} from "lucide-react";
import { demoLink, demoSteps, presentationBase } from "../demo/enterprise/screens";
import styles from "./workspace.module.css";

const labels = {
  overview: "Overview",
  audit: "Audit",
  people: "People",
  teams: "My teams",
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
  activity: "Data leaving",
  reports: "Reports",
  copilot: "AI Copilot",
  settings: "Settings",
};

const groups = [
  ["Workspace", [
    ["overview", LayoutGrid, "/"],
    ["audit", Workflow, "/audit"],
    ["people", CircleUserRound, "/leavers"],
    ["teams", Network, "/teams"],
  ]],
  ["Access", [
    ["operations", Server, "/operations"],
    ["incidents", ShieldAlert, "/operations/incidents"],
    ["remediation", Workflow, "/operations/remediation"],
    ["graph", Network, "/operations/graph"],
    ["evidence", Archive, "/operations/evidence"],
    ["activity", ShieldOff, "/operations/activity"],
  ]],
  ["Monitoring", [
    ["alerts", Bell, "/operations/alerts"],
    ["integrations", Plug, "/operations/integrations"],
    ["fleet", Server, "/operations/fleet"],
  ]],
  ["Compliance", [
    ["regulations", BookOpen, "/workspace/regulations"],
    ["policies", FileCheck, "/audit-plan"],
    ["reports", ChartColumn, "/reports"],
  ]],
  ["Assistant", [
    ["copilot", Bot, "/operations/copilot"],
    ["settings", Settings, "/admin"],
  ]],
];

function Profile({ mockDemo, logout }) {
  const [open, setOpen] = useState(false);
  const [me, setMe] = useState(null);
  const [failed, setFailed] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open || mockDemo || me || failed) return;
    fetch("/api/v1/me", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setMe)
      .catch(() => setFailed(true));
  }, [open, mockDemo, me, failed]);
  useEffect(() => {
    if (!open) return;
    const close = (event) => {
      if (event.type === "keydown" ? event.key === "Escape" : !box.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  const profile = mockDemo ? { name: "Presenter", role: "demo", organization: "Northstar Finance" } : me;
  const initial = (profile?.name ?? "?").slice(0, 1).toUpperCase();
  return (
    <div className={styles.profile} ref={box}>
      <button type="button" className={styles.avatar} aria-label="Account menu" aria-haspopup="menu"
        aria-expanded={open} onClick={() => setOpen(!open)}>
        {profile ? initial : <CircleUserRound size={22} aria-hidden="true" />}
      </button>
      {open && (
        <div className={styles.menu} role="menu">
          {profile ? (
            <div className={styles.who}>
              <strong>{profile.name}</strong>
              <span>{profile.role} · {profile.organization}</span>
              {profile.canApprove && <span>Can approve removals</span>}
            </div>
          ) : (
            <div className={styles.who}>{failed ? "Account details unavailable." : "Loading…"}</div>
          )}
          {!mockDemo && <Link href="/admin" role="menuitem" onClick={() => setOpen(false)}><Settings size={16} aria-hidden="true" />Settings</Link>}
          {!mockDemo && logout === "saml" && (
            <form method="post" action="/api/saml/logout"><button type="submit" role="menuitem">Sign out</button></form>
          )}
          {!mockDemo && logout && logout !== "saml" && <a href={logout} role="menuitem">Sign out</a>}
        </div>
      )}
    </div>
  );
}

export default function Shell({ children, logout, liveDemo, mockDemo }) {
  const routed = usePathname();
  // The presentation rewrites /audits/... to /demo/enterprise/... on the server only, so there the
  // address bar is read after mount; reading it during render would not match the server HTML.
  const [address, setAddress] = useState(null);
  useEffect(() => { if (mockDemo) setAddress(window.location.pathname); }, [mockDemo, routed]);
  const path = mockDemo ? address ?? "" : routed;
  const sections = mockDemo
    ? [[null, [
        ["Start", LayoutGrid, demoLink("overview")],
        ...demoSteps.map(([id, label], index) => [
          index + 1 + ". " + label,
          [FileCheck, Bot, Plug, ShieldAlert, Workflow, ChartColumn][index],
          demoLink(id),
        ]),
        ["Live laptop scan", Laptop, presentationBase + "/laptop"],
      ]]]
    : groups.map(([title, items]) => [title, items.map(([id, Icon, href]) => [labels[id], Icon, href])]);
  if (liveDemo && !mockDemo)
    sections[0][1].push(["Organization audit", FileCheck, "/demo"]);
  const all = sections.flatMap(([, items]) => items);
  // The longest matching address wins, so /operations/alerts does not also light up Operations.
  const active = all
    .filter(([, , href]) => href === path || (href !== "/" && path.startsWith(href + "/")))
    .sort((x, y) => y[2].length - x[2].length)[0]?.[0];

  function renderLink([label, Icon, href]) {
    return (
      <Link key={label} href={href} aria-current={active === label ? "page" : undefined} title={label}>
        <Icon size={18} aria-hidden="true" />
        <span>{label}</span>
      </Link>
    );
  }

  return (
    <div className={styles.canvas}>
      <a className={styles.skip} href="#content">Skip to content</a>
      <header className={styles.topbar}>
        <Link href={mockDemo ? demoLink("overview") : "/"} className={styles.brand}>
          <ShieldCheck aria-hidden="true" />
          ComplyOS
        </Link>
        <div className={styles.tools}>
          <Link href={mockDemo ? demoLink("findings") : "/operations/alerts"} aria-label="Collection alerts">
            <Bell size={18} />
          </Link>
          <Profile mockDemo={mockDemo} logout={logout} />
        </div>
      </header>
      <div className={styles.layout}>
        <nav className={styles.navigation} aria-label="Workspace">
          {sections.map(([title, items]) => (
            <div key={title ?? "all"} className={styles.group}>
              {title && <h2 className={styles.groupTitle}>{title}</h2>}
              {items.map(renderLink)}
            </div>
          ))}
        </nav>
        <div className={styles.content} id="content">{children}</div>
      </div>
    </div>
  );
}
