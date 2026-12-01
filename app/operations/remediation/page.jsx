"use client";
import AccessReviews from "../../access-reviews";
export default function Page() {
  return (
    <main>
      <h1>Remediation</h1>
      <p>Proposals to remove excess access. A second person approves, then a fresh read-only check confirms the removal.</p>
      <AccessReviews view="remediation" />
    </main>
  );
}
