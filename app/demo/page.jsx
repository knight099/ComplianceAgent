import { notFound } from "next/navigation";
import Audit from "./audit";
export const dynamic = "force-dynamic";
export default function Page() {
  if (process.env.COMPLYOS_LOCAL_DEMO !== "1") notFound();
  return <Audit model={Boolean(process.env.DEMO_AI_PROVIDER && process.env.DEMO_AI_MODEL)} />;
}
