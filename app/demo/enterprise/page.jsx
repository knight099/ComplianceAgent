import { notFound, redirect } from "next/navigation";
import Session from "./session";
import { demoLink, demoScreens } from "./screens";

export default async function Page({ searchParams }) {
  if (process.env.COMPLYOS_MOCK_DEMO !== "1") notFound();
  const { screen } = await searchParams;
  if (Object.hasOwn(demoScreens, screen) && screen !== "overview")
    redirect(demoLink(screen));
  return <Session screen="overview" />;
}
