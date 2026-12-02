import Teams from "./teams";

export const metadata = { title: "My teams · ComplyOS" };

export default function Page() {
  return (
    <main>
      <h1>My teams</h1>
      <Teams />
    </main>
  );
}
