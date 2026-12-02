import { notFound } from "next/navigation";
import LiveLaptop from "./live-laptop";

export const metadata = { title: "Live laptop scan" };

export default function LaptopPage() {
  if (process.env.COMPLYOS_MOCK_DEMO !== "1") notFound();
  return <LiveLaptop />;
}
