import Leavers from "./leavers";

export const metadata = { title: "People · ComplyOS" };

export default function Page() {
  return (
    <main>
      <h1>People with access to remove</h1>
      <p>
        Each person HR marks as terminated, or whose database access breaks policy, with every
        system where access remains. Removals need a second person to approve and are confirmed
        by a fresh read-only check.
      </p>
      <Leavers />
    </main>
  );
}
