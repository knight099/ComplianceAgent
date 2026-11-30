import { notFound } from "next/navigation";
import Session from "./session";
export const dynamic = "force-dynamic";
export default function Page() {
  if (process.env.COMPLYOS_MOCK_DEMO !== "1") notFound();
  return <Session />;
}
