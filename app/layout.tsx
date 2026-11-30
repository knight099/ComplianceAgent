import "./style.css";
import Shell from "./ui/shell";
import { gatewayPath } from "../lib/gateway-path.mjs";
export const dynamic = "force-dynamic";
export const metadata = {
  title: "ComplyOS · Access intelligence",
  description: "Evidence-backed access review and remediation",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body><Shell logout={process.env.AUTH_MODE === "saml" ? "saml" : process.env.AUTH_MODE === "oidc" && gatewayPath(process.env.OIDC_GATEWAY_LOGOUT_PATH)}
        liveDemo={process.env.COMPLYOS_LOCAL_DEMO === "1"} mockDemo={process.env.COMPLYOS_MOCK_DEMO === "1"}>{children}</Shell></body>
    </html>
  );
}
