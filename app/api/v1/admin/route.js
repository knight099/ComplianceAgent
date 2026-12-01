import { requireOperator } from "../../../../lib/auth.mjs";
import { readJson } from "../../../../lib/read-json.mjs";
import { createScimToken, listScimTokens, revokeScimToken, ScimError } from "../../../../lib/scim.mjs";
import { samlConfig } from "../../../../lib/saml.mjs";
import { createEnrollmentToken, listRelayKeys } from "../../../../lib/relay-keys.mjs";
import { RetentionError, placeHold, releaseHold, retentionStatus, runRetention, setPolicy } from "../../../../lib/retention.mjs";
import {
  AdminError, adminEvents, connectSystem, connectionStatus, connections, enrollLaptop, inviteOperator, isAdmin,
  listIdentities, revokeIdentity, updateOperator, listPrivilegeRequests, decidePrivilege, revokeLaptop, listLaptops,
} from "../../../../lib/admin.mjs";
import { integrationStatus } from "../../../../lib/integration-sync.mjs";

export const dynamic = "force-dynamic";
const reply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function admin(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  if (!isAdmin(operator))
    return reply({ error: "Administration needs an individual account with the admin role", mode: process.env.AUTH_MODE || "shared" }, 403);
  return operator;
}

export async function GET(req) {
  const operator = await admin(req);
  if (operator instanceof Response) return operator;
  const [identities, status, events] = await Promise.all([
    listIdentities(operator.organization_id), connectionStatus(operator.organization_id), adminEvents(operator.organization_id),
  ]);
  return reply({
    organization: operator.organization_id, you: operator.name, mode: process.env.AUTH_MODE,
    operatorsManagedBy: process.env.AUTH_MODE === "oidc" ? "identity provider" : "complyos",
    identities, connections: status, events,
    catalog: Object.fromEntries(Object.entries(connections).map(([k, c]) => [k, { label: c.label, ask: c.ask, executor: Boolean(c.executor) }])),
    laptopEnrollment: true,
    scimTokens: await listScimTokens(operator.organization_id),
    retention: await retentionStatus(operator.organization_id),
    relayKeys: await listRelayKeys(operator.organization_id),
    integrations: await integrationStatus(operator.organization_id).catch(() => []),
    privilegeRequests: await listPrivilegeRequests(operator.organization_id),
    laptops: await listLaptops(operator.organization_id),
    scimUrl: (process.env.PUBLIC_URL || new URL(req.url).origin).replace(/\/$/, "") + "/scim/v2",
    sso: (() => {
      try {
        const c = samlConfig();
        return c ? { enabled: true, entityId: c.entityId, acsUrl: c.acsUrl, metadataUrl: c.entityId.endsWith("/api/saml/metadata") ? c.entityId : null } : { enabled: false };
      } catch (e) {
        return { enabled: false, error: e.message };
      }
    })(),
  });
}

// POST {op: invite | update | revoke | connect | enroll, ...}
export async function POST(req) {
  const operator = await admin(req);
  if (operator instanceof Response) return operator;
  const { value, error } = await readJson(req);
  if (error) return error;
  try {
    switch (value?.op) {
      case "invite": return reply(await inviteOperator(operator, value), 201);
      case "update": return reply(await updateOperator(operator, value));
      case "decide_privilege": return reply(await decidePrivilege(operator, value));
      case "revoke_laptop": return reply(await revokeLaptop(operator, value));
      case "revoke": return reply(await revokeIdentity(operator, value));
      case "connect": return reply(await connectSystem(operator, value), 201);
      case "enroll": return reply(await enrollLaptop(operator, value), 201);
      case "create_scim_token": return reply({ name: value.name, token: await createScimToken(operator, value.name) }, 201);
      case "revoke_scim_token": return reply({ revoked: await revokeScimToken(operator, value.name) });
      case "relay_enrollment": return reply(await createEnrollmentToken(operator, value), 201);
      case "set_retention": return reply(await setPolicy(operator, value));
      case "place_hold": return reply(await placeHold(operator, value), 201);
      case "release_hold": return reply(await releaseHold(operator, value));
      case "retention_preview": return reply({ result: await runRetention(operator.organization_id, operator.name, true) });
      case "retention_run": return reply({ result: await runRetention(operator.organization_id, operator.name, false) });
      default: return reply({ error: "Unknown operation" }, 400);
    }
  } catch (e) {
    if (e instanceof AdminError || e instanceof ScimError || e instanceof RetentionError) return reply({ error: e.message }, e.status);
    if (e.code === "23505") return reply({ error: "That name is already in use" }, 409);
    if (/^Invalid (relay name|source)$/.test(e.message)) return reply({ error: e.message }, 400);
    throw e;
  }
}
