"use client";
import useRuns from "../../use-runs";
import CollectionAlerts from "../../collection-alerts";
export default function Page() {
  const { runs, error } = useRuns();
  return (
    <main>
      <h1>Collection alerts</h1>
      <p>Collections that failed, went stale or changed state.</p>
      {error && <p role="alert">{error}</p>}
      <CollectionAlerts runs={runs} />
    </main>
  );
}
