"use client";
import { useEffect, useState } from "react";
import {demoLink, demoScreens} from "../demo/enterprise/screens";
import { usePathname } from "next/navigation";
import { ShieldCheck, LayoutGrid, ShieldAlert, Network, BookOpen, FileCheck, Workflow, Plug, Server, Archive, ChartColumn, Bot, Settings, Bell, CircleUserRound } from "lucide-react";
import styles from "./workspace.module.css";

const design = "https://github.com/knight099/ComplianceAgent/blob/main/docs/complyos-2-system-design.md";
const navigation = [
  ["Overview", LayoutGrid, "/"],
  ["Operations", Server, "/operations"],
  ["Access incidents", ShieldAlert, "/operations#access-incidents"],
  ["Collection alerts", ShieldAlert, "/operations#alerts"],
  ["Enterprise graph", Network, "/operations"],
  ["Regulations", BookOpen, design + "#10-regulatory-intelligence-engine"],
  ["Policies", FileCheck, design + "#11-policy-evaluation-architecture"],
  ["Remediation", Workflow, design + "#14-remediation-orchestration-architecture"],
  ["Integrations", Plug, "/operations#health"],
  ["Agent fleet", Server, "/operations#health"],
  ["Evidence", Archive, "/operations"],
  ["Reports", ChartColumn, "/reports"],
  ["AI Copilot", Bot, "/operations#model"],
  ["Settings", Settings, "/operations#model"],
];
export default function Shell({children,logout,liveDemo,mockDemo}) {
  const path = usePathname();
  const [hash,setHash] = useState("");
  useEffect(() => {
    const sync = () => setHash(mockDemo ? window.location.search : window.location.hash);
    sync();
    window.addEventListener("hashchange",sync);
    return () => window.removeEventListener("hashchange",sync);
  },[path,mockDemo]);
  const links = mockDemo ? Object.entries(demoScreens).map(([id,label], index) => [label,navigation[index][1],demoLink(id)]) : [...navigation];
  if (liveDemo && !mockDemo) links.push(["Organization audit",FileCheck,"/demo"]);
  const home = mockDemo ? demoLink("overview") : "/";
  const active = (links.find(link => link[2] === path + hash) ?? links.find(link => link[2] === path))?.[0];
  return <div className={styles.canvas}>
    <header className={styles.topbar}>
      <a href={home} className={styles.brand}><ShieldCheck aria-hidden="true"/>ComplyOS</a>
      <div className={styles.tools}>
        {!mockDemo && logout && <a href={logout}>Sign out</a>}
        <a href={mockDemo ? demoLink("alerts") : "/operations#alerts"} aria-label="Collection alerts"><Bell size={18}/></a>
        <a href={mockDemo ? demoLink("operations") : "/operations"} aria-label="Open operator workspace"><CircleUserRound size={22}/></a>
      </div>
    </header>
    <div className={styles.layout}>
      <nav className={styles.navigation} aria-label="Workspace">
        {links.map(([label,Icon,href]) => <a key={label} href={href} aria-current={active===label?"page":undefined} title={href.startsWith("https:")?label+" architecture":label}>
          <Icon size={18} aria-hidden="true"/><span>{label}</span>
        </a>)}
      </nav>
      <div className={styles.content}>{children}</div>
    </div>
  </div>;
}
