import { redirect } from "next/navigation";
import { gatewayPath } from "../lib/gateway-path.mjs";
import OverviewResults from "./overview-results";
export const dynamic = "force-dynamic";
export default function Overview() {
  if (process.env.COMPLYOS_MOCK_DEMO === "1") redirect("/demo/enterprise");
  const login = process.env.AUTH_MODE === "oidc" && gatewayPath(process.env.OIDC_GATEWAY_LOGIN_PATH);
  return <main><h1>Compliance overview</h1><OverviewResults login={login}/></main>;
}
