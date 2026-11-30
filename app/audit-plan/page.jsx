import AuditPlanner from "./planner";

export const metadata = { title: "Audit plan · ComplyOS" };

export default function Page() {
  return (
    <main>
      <h1>Build an audit plan from your policies</h1>
      <p>
        Upload your SOPs or regulatory extracts. ComplyOS proposes the checks it can run,
        each quoting the policy line it comes from. Review the plan before collecting evidence.
      </p>
      <AuditPlanner />
    </main>
  );
}
