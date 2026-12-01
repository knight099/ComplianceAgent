import { ScimError, deleteUser, getUsers, patchUser, replaceUser, scimError, scimOrganization, scimReply, toResource } from "../../../../../lib/scim.mjs";

export const dynamic = "force-dynamic";
const base = (req) => (process.env.PUBLIC_URL || new URL(req.url).origin).replace(/\/$/, "");
const defaultRole = () => (["reviewer", "analyst"].includes(process.env.SCIM_DEFAULT_ROLE) ? process.env.SCIM_DEFAULT_ROLE : "reviewer");
async function body(req) {
  if (Number(req.headers.get("content-length") ?? 0) > 65536) throw new ScimError(413, "Request too large");
  const chunks = [];
  let size = 0;
  for await (const chunk of req.body ?? []) {
    size += chunk.length;
    if (size > 65536) throw new ScimError(413, "Request too large");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  try { return JSON.parse(text); } catch { throw new ScimError(400, "Invalid JSON", "invalidSyntax"); }
}
async function handle(req, params, work) {
  const org = await scimOrganization(req);
  if (!org) return scimError(new ScimError(401, "Invalid SCIM token"));
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return scimError(new ScimError(404, "User not found"));
  try { return await work(org, id); } catch (e) { if (e instanceof ScimError) return scimError(e); throw e; }
}

export const GET = (req, { params }) => handle(req, params, async (org, id) => {
  const u = (await getUsers(org, { id }))[0];
  if (!u) throw new ScimError(404, "User not found");
  return scimReply(toResource(u, base(req)));
});
export const PUT = (req, { params }) => handle(req, params, async (org, id) => scimReply(await replaceUser(org, id, await body(req), base(req), defaultRole())));
export const PATCH = (req, { params }) => handle(req, params, async (org, id) => scimReply(await patchUser(org, id, await body(req), base(req))));
export const DELETE = (req, { params }) => handle(req, params, async (org, id) => { await deleteUser(org, id); return scimReply(null, 204); });
