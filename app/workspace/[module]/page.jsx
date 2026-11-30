import { notFound, redirect } from "next/navigation";
import { demoLink } from "../../demo/enterprise/screens";
import { Panel } from "../../ui/workspace";

const modules = {
  regulations: {
    title: "Regulations",
    heading: "Review regulatory controls",
    description: "Use the reviewed regulatory clause or internal SOP reference in the access assessment to trace each check back to its source.",
    href: "/reports",
    action: "Open access review reports",
  },
  policies: {
    title: "Policies",
    heading: "Review the policy used for an assessment",
    description: "An access review report contains the policy ID, version, reviewer and reference used to evaluate permissions.",
    href: "/reports",
    action: "Open a policy-backed report",
  },
};

export default async function ModulePage({ params }) {
  const { module } = await params;
  if (!Object.hasOwn(modules, module)) notFound();
  if (process.env.COMPLYOS_MOCK_DEMO === "1") redirect(demoLink(module));
  const { title, heading, description, href, action } = modules[module];
  return <main>
    <h1>{title}</h1>
    <Panel title={heading}>
      <p>{description}</p>
      <a href={href}>{action} →</a>
    </Panel>
  </main>;
}
