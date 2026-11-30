import { notFound } from "next/navigation";
import Session from "../session";
import { demoScreens } from "../screens";

export default async function DemoScreen({ params }) {
  const { screen } = await params;
  if (process.env.COMPLYOS_MOCK_DEMO !== "1" || !Object.hasOwn(demoScreens, screen))
    notFound();
  return <Session key={screen} screen={screen} />;
}
