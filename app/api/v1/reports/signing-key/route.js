import { signingKey } from "../../../../../lib/report-signing.mjs";

export const dynamic = "force-dynamic";

// Public key for verifying audit reports. Public by design so auditors can fetch it.
export async function GET(req) {
  const { publicPem, keyId } = signingKey();
  if (new URL(req.url).searchParams.get("format") === "pem")
    return new Response(publicPem, { headers: { "Content-Type": "application/x-pem-file", "Content-Disposition": 'attachment; filename="complyos-report-key.pem"' } });
  return Response.json({ keyId, algorithm: "Ed25519", publicKey: publicPem });
}
