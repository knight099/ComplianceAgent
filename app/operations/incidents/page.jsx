"use client";
import AccessReviews from "../../access-reviews";
export default function Page() {
  return (
    <main>
      <h1>Access incidents</h1>
      <p>Excess database access found in collected reviews, with the people who investigate and close each one.</p>
      <AccessReviews view="incidents" />
    </main>
  );
}
