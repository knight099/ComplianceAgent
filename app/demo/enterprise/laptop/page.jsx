import { notFound, redirect } from "next/navigation";
import { demoLink } from "../screens";

// The live laptop scan is now step 3 of the audit.
export default function LaptopPage() {
  if (process.env.COMPLYOS_MOCK_DEMO !== "1") notFound();
  redirect(demoLink("audit"));
}
