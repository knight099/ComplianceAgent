"use client";
import useRuns from "../../use-runs";
import ModelConnection from "../../model-connection";
import AiActivity from "../../ai-activity";
export default function Page() {
  const { runs, error } = useRuns();
  return (
    <main>
      <h1>AI Copilot</h1>
      <p>Connect a model and review what the assistant has done.</p>
      {error && <p role="alert">{error}</p>}
      <ModelConnection runs={runs} />
      <AiActivity />
    </main>
  );
}
