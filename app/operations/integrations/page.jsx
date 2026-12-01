"use client";
import useRuns from "../../use-runs";
import CollectionHealth from "../../collection-health";
import DirectConnections from "../../admin/direct-connections";
import Connections from "../../admin/connections";
export default function Page() {
  const { runs, error } = useRuns();
  return (
    <main>
      <h1>Integrations</h1>
      <p>Connect your systems and laptops. Everything is read-only, and each connection shows whether it is still reporting.</p>
      {error && <p role="alert">{error}</p>}
      <CollectionHealth runs={runs} />
      <DirectConnections />
      <details>
        <summary>Advanced: relay credentials and single laptops</summary>
        <p>Manage the relays you downloaded, enroll one laptop by hand, or connect a system through a relay so its credentials stay inside your network.</p>
        <Connections />
      </details>
    </main>
  );
}
