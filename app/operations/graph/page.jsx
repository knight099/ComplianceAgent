"use client";
import DataMap from "../../data-map";
import { AccessOnDate } from "../../access-history";
import OAuthApps from "../../oauth-apps";
import Breaches from "../../breaches";
export default function Page() {
  return (
    <main>
      <h1>Enterprise graph</h1>
      <p>Who can reach personal data, which apps and public files expose it, and what changed over time.</p>
      <DataMap />
      <AccessOnDate />
      <OAuthApps />
      <Breaches />
    </main>
  );
}
