import { samlConfig, samlProvider } from "../../../../lib/saml.mjs";

export const dynamic = "force-dynamic";

// Service provider metadata to upload to the identity provider.
export async function GET() {
  const config = samlConfig();
  if (!config) return new Response("Single sign-on is not enabled", { status: 404 });
  return new Response(samlProvider(config).generateServiceProviderMetadata(null), { headers: { "Content-Type": "application/samlmetadata+xml" } });
}
