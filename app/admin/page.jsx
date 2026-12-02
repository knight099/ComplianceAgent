import Admin from "./admin";

export const metadata = { title: "Settings · ComplyOS" };

export default function Page() {
  return (
    <main>
      <h1>Settings</h1>
      <p>People, sign-in, retention and teams. Systems, relays and laptops are on <a href="/operations/integrations">Integrations</a>.</p>
      <Admin />
    </main>
  );
}
