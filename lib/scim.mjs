// SCIM 2.0 user provisioning (RFC 7643/7644) for Okta, Microsoft Entra ID and others.
// Users created here sign in with SAML only (they get no usable password). Deactivating or
// deleting a user revokes their access and ends their sessions at once.
import { createHash, randomBytes } from "node:crypto";
import { database, organizationTransaction, scopedQuery } from "./store.mjs";
import { newSecret } from "./identities.mjs";

export const userSchema = "urn:ietf:params:scim:schemas:core:2.0:User";
const listSchema = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
const errorSchema = "urn:ietf:params:scim:api:messages:2.0:Error";
const patchSchema = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
const hash = (v) => createHash("sha256").update(v).digest("hex");
const roles = ["reviewer", "analyst", "admin"];

export class ScimError extends Error {
  constructor(status, detail, scimType) {
    super(detail);
    this.status = status;
    this.scimType = scimType;
  }
}
export const scimReply = (body, status = 200) =>
  new Response(body === null ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/scim+json", "Cache-Control": "no-store" } });
export const scimError = (e) => scimReply({ schemas: [errorSchema], status: String(e.status), detail: e.message, ...(e.scimType ? { scimType: e.scimType } : {}) }, e.status);

export async function scimOrganization(req) {
  const header = req.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  if (!/^scim_[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const { rows } = await database().query("SELECT public.authenticate_scim($1) AS org", [hash(token)]);
  return rows[0]?.org ?? null;
}

export async function createScimToken(admin, name) {
  if (!/^[A-Za-z0-9_.-]{1,60}$/.test(name ?? "")) throw new ScimError(400, "Token names use letters, digits, dot, dash and underscore");
  const token = "scim_" + randomBytes(32).toString("base64url");
  await scopedQuery("assessment", admin.organization_id,
    "INSERT INTO scim_tokens(organization_id,name,token_hash,created_by) VALUES ($1,$2,$3,$4)", [admin.organization_id, name, hash(token), admin.name]);
  return token;
}
export async function revokeScimToken(admin, name) {
  const r = await scopedQuery("assessment", admin.organization_id,
    "UPDATE scim_tokens SET revoked_at=clock_timestamp() WHERE organization_id=$1 AND name=$2 AND revoked_at IS NULL", [admin.organization_id, name]);
  return r.rowCount === 1;
}
export async function listScimTokens(org) {
  const { rows } = await scopedQuery("assessment", org,
    "SELECT name, created_by, created_at, revoked_at FROM scim_tokens WHERE organization_id=$1 ORDER BY created_at", [org]);
  return rows;
}

// Entra sends booleans as "True"/"False" strings.
const bool = (v) => (typeof v === "string" ? v.toLowerCase() === "true" : Boolean(v));

// Role from the SCIM "roles" attribute: reviewer, analyst or admin, plus "approver".
export function roleOf(values, fallback = "reviewer") {
  const list = (Array.isArray(values) ? values : []).map((r) => String(r?.value ?? r).toLowerCase());
  const role = ["admin", "analyst", "reviewer"].find((r) => list.includes(r)) ?? fallback;
  return { role, canApprove: list.includes("approver") };
}

export function toResource(u, base) {
  return {
    schemas: [userSchema],
    id: u.scim_id,
    externalId: u.external_id ?? undefined,
    userName: u.name,
    displayName: u.display_name ?? undefined,
    active: u.active,
    roles: [{ value: u.role, primary: true }, ...(u.can_approve ? [{ value: "approver" }] : [])],
    meta: { resourceType: "User", created: u.created_at, location: base + "/scim/v2/Users/" + u.scim_id },
  };
}

function fromResource(body, defaultRole) {
  if (!body || typeof body !== "object") throw new ScimError(400, "Body must be a SCIM User", "invalidSyntax");
  const userName = String(body.userName ?? "").trim();
  if (!/^[A-Za-z0-9_.@+-]{1,120}$/.test(userName)) throw new ScimError(400, "userName must be an email-style name of up to 120 characters", "invalidValue");
  const display = body.displayName ?? [body.name?.givenName, body.name?.familyName].filter(Boolean).join(" ");
  return {
    userName,
    externalId: body.externalId ? String(body.externalId).slice(0, 200) : null,
    displayName: display ? String(display).slice(0, 200) : null,
    active: body.active === undefined ? true : bool(body.active),
    ...roleOf(body.roles, defaultRole),
  };
}

async function upsert(org, id, u) {
  try {
    return await organizationTransaction("assessment", org, async (db) => {
      const { rows } = await db.query("SELECT public.scim_upsert_user($1,$2,$3,$4,$5,$6,$7,$8) AS id",
        [id, u.userName, u.externalId, u.displayName, u.role, u.canApprove, u.active, newSecret().secretHash]);
      if (!rows[0].id) throw new ScimError(404, "User not found");
      await db.query("INSERT INTO admin_events(organization_id,actor,action,target,detail) VALUES ($1,'scim',$2,$3,$4)",
        [org, id ? (u.active ? "scim_update_user" : "scim_deactivate_user") : "scim_create_user", u.userName, JSON.stringify({ role: u.role, canApprove: u.canApprove, active: u.active })]);
      return rows[0].id;
    });
  } catch (e) {
    if (e.code === "23505") throw new ScimError(409, "A user with this userName already exists", "uniqueness");
    if (e.code === "22023") throw new ScimError(400, "Invalid user", "invalidValue");
    throw e;
  }
}

export async function getUsers(org, { id = null, userName = null } = {}) {
  const { rows } = await scopedQuery("assessment", org, "SELECT * FROM public.scim_users($1,$2)", [id, userName]);
  return rows;
}

export async function listUsers(org, url, base) {
  const filter = url.searchParams.get("filter");
  let userName = null;
  if (filter) {
    const m = filter.match(/^\s*userName\s+eq\s+"([^"]+)"\s*$/i);
    if (!m) throw new ScimError(400, 'Only filter=userName eq "..." is supported', "invalidFilter");
    userName = m[1];
  }
  const all = await getUsers(org, { userName });
  const start = Math.max(1, Number(url.searchParams.get("startIndex") ?? 1) || 1);
  const count = Math.min(Math.max(0, Number(url.searchParams.get("count") ?? 100) || 100), 200);
  return { schemas: [listSchema], totalResults: all.length, startIndex: start, itemsPerPage: Math.min(count, Math.max(0, all.length - start + 1)),
    Resources: all.slice(start - 1, start - 1 + count).map((u) => toResource(u, base)) };
}

export async function createUser(org, body, base, defaultRole) {
  const id = await upsert(org, null, fromResource(body, defaultRole));
  return toResource((await getUsers(org, { id }))[0], base);
}

export async function replaceUser(org, id, body, base, defaultRole) {
  if (!(await getUsers(org, { id })).length) throw new ScimError(404, "User not found");
  await upsert(org, id, fromResource(body, defaultRole));
  return toResource((await getUsers(org, { id }))[0], base);
}

// PATCH as sent by Okta (value objects) and Entra (path + string booleans).
export async function patchUser(org, id, body, base) {
  if (!Array.isArray(body?.Operations) || !(body.schemas ?? []).includes(patchSchema)) throw new ScimError(400, "Body must be a SCIM PatchOp", "invalidSyntax");
  const current = (await getUsers(org, { id }))[0];
  if (!current) throw new ScimError(404, "User not found");
  const next = {
    userName: current.name, externalId: current.external_id, displayName: current.display_name,
    active: current.active, role: current.role, canApprove: current.can_approve,
  };
  const set = (path, value) => {
    const p = String(path).toLowerCase();
    if (p === "active") next.active = bool(value);
    else if (p === "username") next.userName = String(value);
    else if (p === "displayname") next.displayName = String(value).slice(0, 200);
    else if (p === "externalid") next.externalId = String(value).slice(0, 200);
    else if (p.startsWith("roles")) Object.assign(next, roleOf(Array.isArray(value) ? value : [{ value }], next.role));
    else if (p.startsWith("name.") || p.startsWith("emails") || p === "name" || p.startsWith("urn:")) {
      // Accepted and ignored: ComplyOS keeps only the attributes it uses.
    } else throw new ScimError(400, "Unsupported attribute " + path, "invalidPath");
  };
  for (const op of body.Operations) {
    const kind = String(op.op ?? "").toLowerCase();
    if (!["add", "replace", "remove"].includes(kind)) throw new ScimError(400, "Unsupported operation " + op.op, "invalidSyntax");
    if (kind === "remove") {
      if (String(op.path).toLowerCase().startsWith("roles")) Object.assign(next, { role: "reviewer", canApprove: false });
      continue;
    }
    if (op.path) set(op.path, op.value);
    else if (op.value && typeof op.value === "object") for (const [k, v] of Object.entries(op.value)) set(k, v);
  }
  if (!/^[A-Za-z0-9_.@+-]{1,120}$/.test(next.userName)) throw new ScimError(400, "Invalid userName", "invalidValue");
  await upsert(org, id, next);
  return toResource((await getUsers(org, { id }))[0], base);
}

export async function deleteUser(org, id) {
  const current = (await getUsers(org, { id }))[0];
  if (!current) throw new ScimError(404, "User not found");
  await upsert(org, id, { userName: current.name, externalId: current.external_id, displayName: current.display_name,
    active: false, role: current.role, canApprove: current.can_approve });
}
