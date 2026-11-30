import AuditWorkflow from "./workflow";

export const metadata = { title: "Audit · ComplyOS" };

export default function Page() {
  return (
    <main>
      <h1>Audit</h1>
      <AuditWorkflow />
    </main>
  );
}
