import { ScimError, createUser, listUsers, scimError, scimOrganization, scimReply } from "../../../../lib/scim.mjs";

export const dynamic = "force-dynamic";
const base = (req) => (process.env.PUBLIC_URL || new URL(req.url).origin).replace(/\/$/, "");
const defaultRole = () => (["reviewer", "analyst"].includes(process.env.SCIM_DEFAULT_ROLE) ? process.env.SCIM_DEFAULT_ROLE : "reviewer");
async function body(req) {
  const text = await req.text();
  if (text.length > 65536) throw new ScimError(413, "Request too large");
  try { return JSON.parse(text); } catch { throw new ScimError(400, "Invalid JSON", "invalidSyntax"); }
}

export async function GET(req) {
  const org = await scimOrganization(req);
  if (!org) return scimError(new ScimError(401, "Invalid SCIM token"));
  try { return scimReply(await listUsers(org, new URL(req.url), base(req))); } catch (e) { if (e instanceof ScimError) return scimError(e); throw e; }
}
export async function POST(req) {
  const org = await scimOrganization(req);
  if (!org) return scimError(new ScimError(401, "Invalid SCIM token"));
  try { return scimReply(await createUser(org, await body(req), base(req), defaultRole()), 201); } catch (e) { if (e instanceof ScimError) return scimError(e); throw e; }
}
