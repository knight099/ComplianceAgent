import { mayRunAudits, requireOperator, roleRequired } from "../../../../lib/auth.mjs";
import { isAdmin } from "../../../../lib/admin.mjs";
import { checkpointVault, exportVault, vaultStatus } from "../../../../lib/evidence-vault.mjs";
import { log } from "../../../../lib/log.mjs";

export const dynamic = "force-dynamic";

// GET: verify the chain now. GET ?export=1: full export for auditors.
export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  if (new URL(req.url).searchParams.get("export") === "1") {
    // The export holds the text of every record: administrators only (or the single shared operator).
    if (["named", "oidc", "saml"].includes(process.env.AUTH_MODE) && !isAdmin(operator))
      return Response.json({ error: "Exporting the vault needs the admin role" }, { status: 403 });
    const body = await exportVault(operator.organization_id);
    log("info", "evidence vault exported", { organization: operator.organization_id, by: operator.name, entries: body.entries.length });
    return new Response(JSON.stringify(body), {
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="complyos-vault-${operator.organization_id}-${body.exportedAt.slice(0, 10)}.json"`,
        "Cache-Control": "no-store",
      },
    });
  }
  return Response.json(await vaultStatus(operator.organization_id), { headers: { "Cache-Control": "no-store" } });
}

// POST: seal the current head with a signed checkpoint.
export async function POST(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  if (!mayRunAudits(operator)) return roleRequired("Sealing the vault");
  const sealed = await checkpointVault(operator.organization_id, operator.name);
  return Response.json(sealed ?? { error: "The vault is empty" }, { status: sealed ? 201 : 409 });
}
