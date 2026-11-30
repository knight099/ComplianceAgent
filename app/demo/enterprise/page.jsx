import { notFound } from "next/navigation";
import Session from "./session";
export const dynamic = "force-dynamic";
export default async function Page({ searchParams }) {
  if (process.env.COMPLYOS_MOCK_DEMO !== "1") notFound();
  const { screen } = await searchParams;
  return <Session screen={screen || "overview"} />;
}
