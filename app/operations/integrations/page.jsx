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
      <p>Connect systems, enroll relays and laptops, and check that each one is still reporting.</p>
      {error && <p role="alert">{error}</p>}
      <CollectionHealth runs={runs} />
      <DirectConnections />
      <h2>Relays and laptops</h2>
      <p>Private databases, and systems that must keep their credentials inside your network, use a relay you run yourself.</p>
      <Connections />
    </main>
  );
}
