import { notFound, redirect } from "next/navigation";
import LiveFlow from "./live/flow";
import { demoLink, demoScreens } from "./screens";

export default async function Page({ searchParams }) {
  if (process.env.COMPLYOS_MOCK_DEMO !== "1") notFound();
  const { screen } = await searchParams;
  if (Object.hasOwn(demoScreens, screen) && screen !== "overview")
    redirect(demoLink(screen));
  return <LiveFlow screen="overview" />;
}
