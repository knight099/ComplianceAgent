// Direct connections: ComplyOS holds an encrypted credential (an OAuth grant or a token) and runs
// the same read-only checks a relay would, on a schedule. Private databases still use a relay.
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { organizationTransaction } from "./store.mjs";
import { openSecret, sealSecret, vaultConfigured } from "./credential-vault.mjs";
import { publicHttpsOrigin } from "./safe-url.mjs";
import { storeLeaverReport } from "./leaver-access.mjs";
import { storeSharingReview } from "./sharing-reviews.mjs";
import { auditGithubLeavers } from "../connectors/github/index.mjs";
import { auditEntraLeavers } from "../connectors/entra/leavers.mjs";
import { auditOktaLeavers } from "../connectors/okta/index.mjs";
import { scanSharing } from "../connectors/m365/index.mjs";
import { collectZohoPeople } from "../connectors/zoho-people/index.mjs";
import { collectWorkday } from "../connectors/hr/workday.mjs";
import { collectDarwinbox } from "../connectors/hr/darwinbox.mjs";

export class ConnectionError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const MS = (tenant) => `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0`;
const tenantField = { name: "tenant", label: "Tenant ID or domain", pattern: /^[\w.-]{1,100}$/ };
const text = (name, label, extra = {}) => ({ name, label, pattern: /^[^\s\0][^\0]{0,499}$/, ...extra });

// kind "leaver" and "sharing" are checks that run; "hr" supplies who has left.
export const providers = {
  github: {
    label: "GitHub organization", kind: "leaver", client: "GITHUB", mapping: "GitHub login",
    fields: [{ name: "org", label: "Organization name", pattern: /^[a-z\d](?:[a-z\d-]{0,38})$/i }],
    token: { fields: [], secrets: [{ name: "token", label: "Personal access token (read:org)" }] },
    source: (s) => "github:" + s.org,
    scope: "read:org",
  },
  entra: {
    label: "Microsoft Entra ID tenant", kind: "leaver", client: "MICROSOFT",
    fields: [tenantField],
    token: { fields: [{ name: "clientId", label: "Application (client) ID", pattern: /^[\w-]{8,64}$/ }], secrets: [{ name: "clientSecret", label: "Client secret" }] },
    source: (s) => "entra:" + s.tenant,
    scope: "offline_access https://graph.microsoft.com/User.Read.All",
  },
  okta: {
    label: "Okta organization", kind: "leaver", client: "OKTA",
    fields: [{ name: "url", label: "Okta URL, e.g. https://acme.okta.com", url: true }, text("attribute", "Employee ID attribute (default employeeNumber)", { optional: true, pattern: /^[A-Za-z][A-Za-z0-9_]{0,63}$/ })],
    token: { fields: [], secrets: [{ name: "token", label: "API token" }] },
    source: (s) => "okta:" + new URL(publicHttpsOrigin(s.url, "Okta URL")).host,
    scope: "okta.users.read offline_access",
  },
  m365: {
    label: "Microsoft 365 sharing", kind: "sharing", client: "MICROSOFT",
    fields: [tenantField],
    token: { fields: [{ name: "clientId", label: "Application (client) ID", pattern: /^[\w-]{8,64}$/ }], secrets: [{ name: "clientSecret", label: "Client secret" }] },
    source: (s) => "m365:" + s.tenant,
    scope: "offline_access https://graph.microsoft.com/Sites.Read.All https://graph.microsoft.com/Files.Read.All",
  },
  "zoho-people": {
    label: "Zoho People (HR)", kind: "hr",
    fields: [
      { name: "accounts", label: "Zoho accounts URL, e.g. https://accounts.zoho.in", url: true },
      { name: "people", label: "Zoho People URL, e.g. https://people.zoho.in", url: true },
      text("form", "Employee form name", { optional: true }),
      text("idField", "Employee ID field", { optional: true }), text("statusField", "Status field", { optional: true }), text("roleField", "Role field", { optional: true }),
    ],
    token: { fields: [{ name: "clientId", label: "Client ID", pattern: /^[\w.-]{8,128}$/ }], secrets: [{ name: "clientSecret", label: "Client secret" }, { name: "refreshToken", label: "Refresh token" }] },
    source: () => "hr:zoho-people",
  },
  workday: {
    label: "Workday (HR)", kind: "hr",
    fields: [{ name: "reportUrl", label: "Report-as-a-Service URL", url: true }, text("user", "Integration user", { optional: true }),
      text("idField", "Employee ID field", { optional: true }), text("statusField", "Status field", { optional: true }), text("roleField", "Role field", { optional: true })],
    token: { fields: [], secrets: [{ name: "password", label: "Integration user password", optional: true }, { name: "token", label: "or an OAuth bearer token", optional: true }] },
    source: () => "hr:workday",
  },
  darwinbox: {
    label: "Darwinbox (HR)", kind: "hr",
    fields: [{ name: "url", label: "Darwinbox URL", url: true }, text("user", "User", { optional: true }),
      text("idField", "Employee ID field", { optional: true }), text("statusField", "Status field", { optional: true }), text("roleField", "Role field", { optional: true })],
    token: { fields: [], secrets: [{ name: "apiKey", label: "API key", optional: true }, { name: "datasetKey", label: "Dataset key", optional: true }, { name: "password", label: "Password", optional: true }] },
    source: () => "hr:darwinbox",
  },
};
const HR = Object.keys(providers).filter((p) => providers[p].kind === "hr");

export function catalog(env = process.env) {
  return Object.fromEntries(Object.entries(providers).map(([id, p]) => [id, {
    label: p.label, kind: p.kind, mapping: p.mapping ?? null,
    fields: p.fields.map(({ name, label, optional }) => ({ name, label, optional: Boolean(optional) })),
    tokenFields: p.token.fields.map(({ name, label }) => ({ name, label })),
    secrets: p.token.secrets.map(({ name, label, optional }) => ({ name, label, optional: Boolean(optional) })),
    oauth: oauthAvailable(id, env),
  }]));
}

export const appOrigin = (req, env = process.env) => (env.PUBLIC_URL || new URL(req.url).origin).replace(/\/$/, "");
export const redirectUri = (req, env = process.env) => appOrigin(req, env) + "/api/v1/connections/oauth/callback";

// ---- Sign-in (OAuth) ----------------------------------------------------------------------------

export function oauthClient(provider, env = process.env) {
  const p = providers[provider];
  if (!p?.client) return null;
  const id = env[p.client + "_OAUTH_CLIENT_ID"], secret = env[p.client + "_OAUTH_CLIENT_SECRET"];
  return id && secret ? { id, secret } : null;
}
export function oauthAvailable(provider, env = process.env) {
  return Boolean(vaultConfigured(env) && oauthClient(provider, env));
}

function stateKey(env) {
  return createHmac("sha256", Buffer.from(env.COMPLYOS_SECRET_KEY, "hex")).update("oauth-state").digest();
}
export function makeState(operator, provider, settings, env = process.env, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ o: operator.organization_id, u: operator.name, p: provider, s: settings, e: now + 10 * 60000, n: randomBytes(8).toString("hex") })).toString("base64url");
  return body + "." + createHmac("sha256", stateKey(env)).update(body).digest("base64url");
}
export function readState(value, operator, env = process.env, now = Date.now()) {
  const [body, sig] = String(value ?? "").split(".");
  const want = createHmac("sha256", stateKey(env)).update(body ?? "").digest();
  const got = Buffer.from(sig ?? "", "base64url");
  if (!body || got.length !== want.length || !timingSafeEqual(got, want)) throw new ConnectionError("The sign-in link is not valid. Start again.", 400);
  const state = JSON.parse(Buffer.from(body, "base64url").toString());
  if (state.e < now) throw new ConnectionError("The sign-in link expired. Start again.", 400);
  if (state.o !== operator.organization_id || state.u !== operator.name) throw new ConnectionError("Sign in as the same administrator who started this connection.", 403);
  return state;
}

export function validateInput(provider, input, mode) {
  const p = providers[provider];
  if (!p) throw new ConnectionError("Unknown system");
  const settings = {}, secrets = {};
  const take = (list, into, source) => {
    for (const f of list) {
      const value = typeof source?.[f.name] === "string" ? source[f.name].trim() : "";
      if (!value) {
        if (f.optional) continue;
        throw new ConnectionError(f.label + " is required");
      }
      if (f.pattern && !f.pattern.test(value)) throw new ConnectionError(f.label + " is not valid");
      if (f.url) {
        try {
          publicHttpsOrigin(value, f.label);
        } catch (e) {
          throw new ConnectionError(e.message);
        }
      }
      into[f.name] = value;
    }
  };
  take(p.fields, settings, input);
  if (mode === "token") {
    take(p.token.fields, settings, input);
    take(p.token.secrets, secrets, input);
    if (provider === "workday" && !secrets.password && !secrets.token) throw new ConnectionError("Enter the integration user password or a bearer token");
    if (provider === "workday" && secrets.password && !settings.user) throw new ConnectionError("Integration user is required with a password");
  }
  return { settings, secrets };
}

export function authorizeUrl(provider, settings, state, redirectUri, env = process.env) {
  const p = providers[provider], client = oauthClient(provider, env);
  if (!p || !client) throw new ConnectionError("Sign-in is not set up for this system. Use a token instead.");
  const params = { client_id: client.id, redirect_uri: redirectUri, state, scope: p.scope, response_type: "code" };
  if (provider === "github") return "https://github.com/login/oauth/authorize?" + new URLSearchParams(params);
  if (provider === "okta") return publicHttpsOrigin(settings.url, "Okta URL") + "/oauth2/v1/authorize?" + new URLSearchParams(params);
  return MS(settings.tenant) + "/authorize?" + new URLSearchParams({ ...params, response_mode: "query" });
}

async function tokenCall(url, form, send, what) {
  const res = await send(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams(form), redirect: "error", signal: AbortSignal.timeout(30000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error || !body.access_token) throw new Error(`${what} refused the sign-in (${body.error || "HTTP " + res.status})`);
  return body;
}
function tokenEndpoint(provider, settings) {
  if (provider === "github") return "https://github.com/login/oauth/access_token";
  if (provider === "okta") return publicHttpsOrigin(settings.url, "Okta URL") + "/oauth2/v1/token";
  return MS(settings.tenant) + "/token";
}

export async function exchangeCode(provider, settings, code, redirectUri, env = process.env, send = fetch) {
  const client = oauthClient(provider, env);
  if (!client) throw new ConnectionError("Sign-in is not set up for this system");
  const body = await tokenCall(tokenEndpoint(provider, settings), {
    grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: client.id, client_secret: client.secret,
  }, send, providers[provider].label);
  return body.refresh_token ? { refreshToken: body.refresh_token } : { accessToken: body.access_token };
}

// The bearer token to use now, and the secret to store if the provider rotated it.
export async function accessToken(provider, auth, settings, secret, env = process.env, send = fetch) {
  const p = providers[provider];
  if (auth === "token") {
    if (provider === "entra" || provider === "m365") {
      const body = await tokenCall(MS(settings.tenant) + "/token", {
        grant_type: "client_credentials", client_id: settings.clientId, client_secret: secret.clientSecret, scope: "https://graph.microsoft.com/.default",
      }, send, p.label);
      return { token: body.access_token };
    }
    return { token: secret.token };
  }
  if (secret.accessToken) return { token: secret.accessToken };
  const client = oauthClient(provider, env);
  if (!client) throw new ConnectionError("Sign-in is no longer set up on this server");
  const body = await tokenCall(tokenEndpoint(provider, settings), {
    grant_type: "refresh_token", refresh_token: secret.refreshToken, client_id: client.id, client_secret: client.secret, scope: p.scope,
  }, send, p.label);
  return { token: body.access_token, secret: body.refresh_token && body.refresh_token !== secret.refreshToken ? { refreshToken: body.refresh_token } : undefined };
}

// ---- Storage -----------------------------------------------------------------------------------

const context = (organization, id) => organization + ":" + id;
const audit = (db, organization, actor, action, target, detail = {}) =>
  db.query("INSERT INTO admin_events(organization_id,actor,action,target,detail) VALUES ($1,$2,$3,$4,$5)", [organization, actor, action, target, JSON.stringify(detail)]);

export async function createConnection(admin, provider, mode, settings, secret, env = process.env) {
  if (!vaultConfigured(env)) throw new ConnectionError("Set COMPLYOS_SECRET_KEY on the server before storing connections", 409);
  const p = providers[provider];
  let source;
  try {
    source = p.source(settings);
  } catch (e) {
    throw new ConnectionError(e.message);
  }
  const id = randomUUID();
  const sealed = sealSecret(secret, context(admin.organization_id, id), env);
  return organizationTransaction("assessment", admin.organization_id, async (db) => {
    if (p.kind === "hr") await db.query("UPDATE managed_connections SET revoked_at=clock_timestamp() WHERE organization_id=$1 AND provider = ANY($2) AND revoked_at IS NULL", [admin.organization_id, HR]);
    // A reconnect replaces the earlier connection for the same system.
    await db.query("UPDATE managed_connections SET revoked_at=clock_timestamp() WHERE organization_id=$1 AND source=$2 AND revoked_at IS NULL", [admin.organization_id, source]);
    await db.query(
      `INSERT INTO managed_connections(organization_id,id,provider,source,label,auth,settings,secret,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [admin.organization_id, id, provider, source, p.label, mode, JSON.stringify(settings), sealed, admin.name],
    );
    await audit(db, admin.organization_id, admin.name, "connect_system", source, { provider, mode });
    return { id, source };
  });
}

export async function listConnections(organization) {
  return organizationTransaction("assessment", organization, async (db) => {
    const { rows } = await db.query(
      `SELECT c.id, c.provider, c.source, c.label, c.auth, c.status, c.last_run_at, c.last_error, c.last_report_id, c.interval_minutes, c.next_run_at, c.created_by, c.created_at,
              (SELECT count(*)::int FROM jsonb_object_keys(coalesce(m.mapping,'{}'::jsonb))) AS mapped
       FROM managed_connections c LEFT JOIN connection_mappings m ON m.organization_id=c.organization_id AND m.source=c.source
       WHERE c.organization_id=$1 AND c.revoked_at IS NULL ORDER BY c.created_at`, [organization]);
    return rows.map((r) => ({ ...r, kind: providers[r.provider]?.kind, needsMapping: Boolean(providers[r.provider]?.mapping), mappingLabel: providers[r.provider]?.mapping ?? null }));
  });
}

export async function removeConnection(admin, id) {
  return organizationTransaction("assessment", admin.organization_id, async (db) => {
    const { rows } = await db.query("UPDATE managed_connections SET revoked_at=clock_timestamp() WHERE organization_id=$1 AND id=$2 AND revoked_at IS NULL RETURNING source", [admin.organization_id, id]);
    if (!rows.length) throw new ConnectionError("Connection not found", 404);
    await audit(db, admin.organization_id, admin.name, "remove_connection", rows[0].source);
  });
}

export async function setMapping(admin, id, mapping) {
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping) || Object.keys(mapping).length > 100000 ||
      Object.entries(mapping).some(([k, v]) => typeof v !== "string" || !k || k.length > 200 || !v || v.length > 200))
    throw new ConnectionError('The mapping must be a JSON object of employee ID to login, e.g. {"EMP104":"jordan-lee"}');
  if (new Set(Object.values(mapping).map((v) => v.toLowerCase())).size !== Object.keys(mapping).length)
    throw new ConnectionError("A login is mapped to two employees");
  return organizationTransaction("assessment", admin.organization_id, async (db) => {
    const { rows } = await db.query("SELECT source, provider FROM managed_connections WHERE organization_id=$1 AND id=$2 AND revoked_at IS NULL", [admin.organization_id, id]);
    if (!rows.length || !providers[rows[0].provider].mapping) throw new ConnectionError("This connection does not use a mapping", 404);
    await db.query(
      `INSERT INTO connection_mappings(organization_id,source,mapping,updated_by) VALUES ($1,$2,$3,$4)
       ON CONFLICT (organization_id,source) DO UPDATE SET mapping=EXCLUDED.mapping, updated_by=EXCLUDED.updated_by, updated_at=clock_timestamp()`,
      [admin.organization_id, rows[0].source, JSON.stringify(mapping), admin.name]);
    await db.query("UPDATE managed_connections SET next_run_at=clock_timestamp() WHERE organization_id=$1 AND id=$2", [admin.organization_id, id]);
    await audit(db, admin.organization_id, admin.name, "set_connection_mapping", rows[0].source, { entries: Object.keys(mapping).length });
    return { entries: Object.keys(mapping).length };
  });
}

// ---- Running -----------------------------------------------------------------------------------

function hrSettings(provider, settings, secret) {
  const o = { ...settings, ...secret };
  if (provider === "zoho-people") return { accounts: o.accounts, people: o.people, form: o.form, clientId: o.clientId, clientSecret: o.clientSecret, refreshToken: o.refreshToken, idField: o.idField, statusField: o.statusField, roleField: o.roleField };
  if (provider === "workday") return { reportUrl: o.reportUrl, user: o.user, password: o.password, token: o.token, idField: o.idField, statusField: o.statusField, roleField: o.roleField };
  return { url: o.url, apiKey: o.apiKey, datasetKey: o.datasetKey, user: o.user, password: o.password, idField: o.idField, statusField: o.statusField, roleField: o.roleField };
}
export async function readHrFeed(provider, settings, secret, send = fetch) {
  const s = hrSettings(provider, settings, secret);
  const feed = provider === "zoho-people" ? await collectZohoPeople(s, send) : provider === "workday" ? await collectWorkday(s, send) : await collectDarwinbox(s, send);
  if (!Array.isArray(feed.employees)) throw new Error("The HR system returned no employee list");
  return feed;
}

async function loadHr(organization, env, send) {
  const row = await organizationTransaction("assessment", organization, async (db) =>
    (await db.query("SELECT id, provider, settings, secret FROM managed_connections WHERE organization_id=$1 AND provider = ANY($2) AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1", [organization, HR])).rows[0]);
  if (!row) throw new ConnectionError("Connect your HR system first, so ComplyOS knows who has left");
  const feed = await readHrFeed(row.provider, row.settings, openSecret(row.secret, context(organization, row.id), env), send);
  return { hrObserved: feed.hrObserved, employees: feed.employees };
}

export const hide = (message, values) => values.filter((v) => typeof v === "string" && v.length >= 8).reduce((m, v) => m.split(v).join("[hidden]"), String(message)).slice(0, 400);

// Runs one connection now. Failures are recorded on the connection, never thrown to the caller.
export async function runConnection(organization, id, { env = process.env, send = fetch } = {}) {
  const row = await organizationTransaction("assessment", organization, async (db) =>
    (await db.query("SELECT * FROM managed_connections WHERE organization_id=$1 AND id=$2 AND revoked_at IS NULL", [organization, id])).rows[0]);
  if (!row) throw new ConnectionError("Connection not found", 404);
  const p = providers[row.provider];
  let secret = {};
  const finish = (fields) => organizationTransaction("assessment", organization, (db) => db.query(
    `UPDATE managed_connections SET status=$3, last_run_at=clock_timestamp(), last_error=$4, last_report_id=coalesce($5,last_report_id),
       next_run_at=clock_timestamp() + make_interval(mins => $6) WHERE organization_id=$1 AND id=$2`,
    [organization, id, fields.error ? "failing" : "ok", fields.error ?? null, fields.report ?? null, fields.error ? Math.min(row.interval_minutes, 60) : row.interval_minutes]));
  try {
    secret = openSecret(row.secret, context(organization, id), env);
    if (p.kind === "hr") {
      const feed = await readHrFeed(row.provider, row.settings, secret, send);
      await finish({});
      return { ok: true, summary: feed.employees.length + " employees, " + feed.employees.filter((e) => e.status === "terminated").length + " marked as having left" };
    }
    const hr = await loadHr(organization, env, send);
    const { token, secret: rotated } = await accessToken(row.provider, row.auth, row.settings, secret, env, send);
    if (rotated) {
      secret = rotated;
      await organizationTransaction("assessment", organization, (db) => db.query("UPDATE managed_connections SET secret=$3 WHERE organization_id=$1 AND id=$2", [organization, id, sealSecret(rotated, context(organization, id), env)]));
    }
    const scope = { hrObserved: hr.hrObserved, employees: hr.employees };
    const relay = { organization_id: organization, name: "managed:" + row.source, source: row.source };
    let report, stored;
    if (p.kind === "sharing") {
      report = await scanSharing({ token, tenant: row.settings.tenant }, send);
      if (report.source !== row.source) throw new Error("The system reported a different source than this connection");
      stored = await storeSharingReview(relay, report);
    } else {
      if (row.provider === "github") {
        const mapping = await organizationTransaction("assessment", organization, async (db) =>
          (await db.query("SELECT mapping FROM connection_mappings WHERE organization_id=$1 AND source=$2", [organization, row.source])).rows[0]?.mapping ?? {});
        report = await auditGithubLeavers(scope, { org: row.settings.org, token, mapping, repos: false }, send);
      } else if (row.provider === "entra") report = await auditEntraLeavers(scope, { token, tenant: row.settings.tenant }, send);
      else report = await auditOktaLeavers(scope, { url: publicHttpsOrigin(row.settings.url, "Okta URL"), token, attribute: row.settings.attribute || "employeeNumber" }, send);
      if (report.source !== row.source) throw new Error("The system reported a different source than this connection");
      stored = await storeLeaverReport(relay, report);
    }
    // The checks report read failures (an expired token, a missing permission) inside the report
    // instead of throwing. Keep the report as evidence, but do not call the connection healthy.
    if (report.errors?.length) {
      const message = hide("Incomplete collection: " + report.errors.join("; "), [...Object.values(secret), token, row.settings?.clientId]);
      await finish({ report: stored.id, error: message });
      return { ok: false, report: stored.id, error: message };
    }
    await finish({ report: stored.id });
    return { ok: true, report: stored.id, summary: report.summary };
  } catch (e) {
    const message = hide(e.message, [...Object.values(secret), row.settings?.clientId]);
    await finish({ error: message }).catch(() => {});
    return { ok: false, error: message };
  }
}
