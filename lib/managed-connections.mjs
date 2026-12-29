// Direct connections: an administrator pastes a read-only credential (an app permission, an API
// token or a read-only database login) in the app, and ComplyOS runs the same read-only checks a
// relay would, on a schedule. The credential is encrypted with COMPLYOS_SECRET_KEY and never
// returned by any API. A system ComplyOS cannot reach (a database inside a private network) uses
// a relay instead, and then the credential stays inside the customer's network.
import { randomUUID } from "node:crypto";
import pg from "pg";
import { organizationTransaction } from "./store.mjs";
import { openSecret, sealSecret, vaultConfigured } from "./credential-vault.mjs";
import { assertReachableHost, checkHostSyntax, privateNetworkAllowed, publicHttpsOrigin } from "./safe-url.mjs";
import { storeLeaverReport } from "./leaver-access.mjs";
import { storeSharingReview } from "./sharing-reviews.mjs";
import { validateLeaverReport } from "./leaver-access-contract.mjs";
import { validateClassification } from "./data-classification.mjs";
import { auditGithubLeavers } from "../connectors/github/index.mjs";
import { auditEntraLeavers } from "../connectors/entra/leavers.mjs";
import { auditOktaLeavers } from "../connectors/okta/index.mjs";
import { scanSharing, validateSharingReport } from "../connectors/m365/index.mjs";
import { collectZohoPeople } from "../connectors/zoho-people/index.mjs";
import { collectWorkday } from "../connectors/hr/workday.mjs";
import { collectDarwinbox } from "../connectors/hr/darwinbox.mjs";
import { previousActivity, storeActivity } from "./activity.mjs";

export class ConnectionError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const MS_TOKEN = (tenant) => `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`;
const text = (name, label, extra = {}) => ({ name, label, pattern: /^[^\s\0][^\0]{0,499}$/, ...extra });
const tenant = { name: "tenant", label: "Directory (tenant) ID", placeholder: "00000000-0000-0000-0000-000000000000 or contoso.onmicrosoft.com", pattern: /^[\w.-]{1,100}$/ };
const clientId = { name: "clientId", label: "Application (client) ID", pattern: /^[\w-]{8,64}$/ };
const activityField = { name: "activity", label: "Activity checks", choices: [["off", "Off"], ["on", "On"]], optional: true };
const name = (example) => ({ name: "name", label: "A short name for this system", placeholder: example, pattern: /^[A-Za-z0-9_.-]{1,60}$/ });
const db = (port) => [
  { name: "host", label: "Host", placeholder: "db.example.com", pattern: /^[A-Za-z0-9.-]{1,253}$/ },
  { name: "port", label: "Port", placeholder: String(port), pattern: /^\d{2,5}$/, optional: true },
  { name: "database", label: "Database name", pattern: /^[A-Za-z0-9_$.-]{1,128}$/ },
  { name: "user", label: "Read-only user", pattern: /^[^\s\0'"\\]{1,128}$/ },
  { name: "tls", label: "Encryption", choices: [["verify", "TLS, check the certificate (recommended)"], ["any", "TLS, any certificate (self-signed)"], ["none", "No encryption (only when ComplyOS runs inside your network)"]], optional: true },
];

// Each system: what to paste, where to get it in the customer's own console, and what ComplyOS reads.
export const providers = {
  github: {
    label: "GitHub", group: "Identity and code", kind: "leaver", mapping: "GitHub login",
    reads: "Organization members, outside collaborators, pending invitations and teams.",
    steps: [
      "In GitHub, open your profile picture → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token.",
      "Resource owner: your organization. Expiration: up to one year (set a reminder to renew it).",
      "Organization permissions → Members: Read-only. Nothing else.",
      "Generate the token, copy it and paste it below with your organization name.",
    ],
    fields: [{ name: "org", label: "Organization name", placeholder: "acme", pattern: /^[a-z\d](?:[a-z\d-]{0,38})$/i }],
    secrets: [{ name: "token", label: "Token" }],
    source: (s) => "github:" + s.org,
  },
  entra: {
    label: "Microsoft Entra ID", group: "Identity and code", kind: "leaver",
    reads: "User accounts: employee ID and whether sign-in is enabled.",
    steps: [
      "In the Azure portal open Microsoft Entra ID → App registrations → New registration. Name it ComplyOS, single tenant, no redirect URI.",
      "API permissions → Add a permission → Microsoft Graph → Application permissions → User.Read.All → Add. Then click Grant admin consent.",
      "Certificates & secrets → New client secret (24 months). Copy the Value straight away; Azure shows it once.",
      "From Overview copy the Directory (tenant) ID and Application (client) ID. Paste all three below.",
    ],
    note: "The same app can also be used for Microsoft 365: add its permissions there and reuse the IDs and secret.",
    activity: {
      label: "Also check sign-ins from devices the company does not manage",
      steps: ["Add Microsoft Graph application permissions AuditLog.Read.All and Policy.Read.All, and grant admin consent. Sign-in logs need Entra ID P1 or P2."],
    },
    fields: [tenant, clientId, activityField],
    secrets: [{ name: "clientSecret", label: "Client secret (the Value)" }],
    source: (s) => "entra:" + s.tenant,
  },
  okta: {
    label: "Okta", group: "Identity and code", kind: "leaver",
    reads: "Users with the HR employee ID, their status, groups and assigned apps.",
    steps: [
      "Sign in to the Okta Admin Console as a Read-only Administrator (tokens act with the rights of the person who creates them).",
      "Security → API → Tokens → Create token. Name it ComplyOS and copy it.",
      "Paste it below with your Okta address, for example https://acme.okta.com.",
    ],
    fields: [{ name: "url", label: "Okta address", placeholder: "https://acme.okta.com", url: true },
      text("attribute", "Profile attribute holding the HR employee ID", { optional: true, placeholder: "employeeNumber", pattern: /^[A-Za-z][A-Za-z0-9_]{0,63}$/ })],
    secrets: [{ name: "token", label: "API token" }],
    source: (s) => "okta:" + new URL(publicHttpsOrigin(s.url, "Okta address")).host,
  },
  m365: {
    label: "Microsoft 365 file sharing", group: "Cloud and files", kind: "sharing",
    reads: "SharePoint and OneDrive sharing links, and whether a publicly shared file holds personal data (counts only).",
    steps: [
      "Use the ComplyOS app registration from Entra ID, or create one the same way.",
      "API permissions → Microsoft Graph → Application permissions → Sites.Read.All and Files.Read.All → Grant admin consent.",
      "Paste the Directory (tenant) ID, Application (client) ID and a client secret below.",
    ],
    activity: {
      label: "Also check downloads of confidential files",
      steps: [
        "Add API permissions → Office 365 Management APIs → Application permissions → ActivityFeed.Read, and Microsoft Graph → User.Read.All. Grant admin consent.",
        "Auditing must be on (Microsoft Purview → Audit; it is on by default). Use the tenant ID (the GUID), not the domain.",
      ],
    },
    fields: [tenant, clientId, activityField],
    secrets: [{ name: "clientSecret", label: "Client secret (the Value)" }],
    source: (s) => "m365:" + s.tenant,
  },
  "zoho-people": {
    label: "Zoho People", group: "HR (who has left)", kind: "hr",
    reads: "Employee ID, employment status and designation only. Names, e-mails and salaries are dropped.",
    steps: [
      "Open the Zoho API console for your region (api-console.zoho.in for India, .com, .eu …) → Add client → Self Client → Create.",
      "Copy the Client ID and Client Secret.",
      "Generate Code tab → scope ZOHOPEOPLE.forms.READ, time 10 minutes, description ComplyOS → Create. Copy the code.",
      "Within 10 minutes paste the client ID, secret and code below. ComplyOS exchanges the code for a long-lived grant.",
    ],
    fields: [{ name: "region", label: "Zoho region", choices: [["in", "India (zoho.in)"], ["com", "United States (zoho.com)"], ["eu", "Europe (zoho.eu)"], ["com.au", "Australia (zoho.com.au)"]] },
      text("form", "Employee form name", { optional: true, placeholder: "employee" }),
      text("idField", "Employee ID field", { optional: true, placeholder: "EmployeeID" }), text("statusField", "Status field", { optional: true, placeholder: "Employeestatus" })],
    secrets: [{ name: "clientId", label: "Client ID" }, { name: "clientSecret", label: "Client secret" }, { name: "code", label: "Generated code" }],
    source: () => "hr:zoho-people",
  },
  workday: {
    label: "Workday", group: "HR (who has left)", kind: "hr",
    reads: "Employee ID, worker status and job profile from one report. Nothing else.",
    steps: [
      "Create an Integration System User (ISU) for ComplyOS.",
      "Create a custom report listing all workers with Employee ID, Worker Status and Job Profile. Check Enable As Web Service and share it with the ISU.",
      "Related actions → Web Service → View URLs → copy the JSON link.",
      "Paste the link, the ISU name and its password below.",
    ],
    fields: [{ name: "reportUrl", label: "Report link (JSON)", placeholder: "https://wd2-impl-services1.workday.com/ccx/service/customreport2/…", url: true },
      text("user", "Integration System User"), text("idField", "Employee ID column", { optional: true, placeholder: "Employee_ID" }),
      text("statusField", "Status column", { optional: true, placeholder: "Worker_Status" })],
    secrets: [{ name: "password", label: "Integration user password" }],
    source: () => "hr:workday",
  },
  darwinbox: {
    label: "Darwinbox", group: "HR (who has left)", kind: "hr",
    reads: "Employee ID, employee status and designation only.",
    steps: [
      "Ask your Darwinbox administrator (or account manager) to enable the Employee master API for ComplyOS.",
      "They give you the API address, an API key, a dataset key and a user name and password for the API.",
      "Paste them below.",
    ],
    fields: [{ name: "url", label: "API address", url: true }, text("user", "API user"),
      text("idField", "Employee ID field", { optional: true, placeholder: "employee_id" }), text("statusField", "Status field", { optional: true, placeholder: "employee_status" })],
    secrets: [{ name: "apiKey", label: "API key" }, { name: "datasetKey", label: "Dataset key" }, { name: "password", label: "API password" }],
    source: () => "hr:darwinbox",
  },
  postgres: {
    label: "PostgreSQL", group: "Databases", kind: "database", engine: "postgres",
    reads: "Table and column names, a small random sample checked inside ComplyOS for personal data (only counts are kept), and protection settings.",
    login: "CREATE ROLE complyos LOGIN PASSWORD '…';\nGRANT CONNECT ON DATABASE payroll TO complyos;\nGRANT USAGE ON SCHEMA public TO complyos;\nGRANT SELECT ON ALL TABLES IN SCHEMA public TO complyos;\nALTER ROLE complyos SET default_transaction_read_only = on;",
    activity: {
      label: "Also check bulk reads of sensitive tables",
      steps: [
        "Turn on the pg_stat_statements extension (shared_preload_libraries, then CREATE EXTENSION pg_stat_statements). Managed services such as RDS and Azure have it as a setting.",
        "GRANT pg_read_all_stats TO complyos;",
        "List the logins your applications use under Activity → Service logins, so only people's logins are flagged.",
      ],
    },
    fields: [name("payroll"), ...db(5432), text("schemas", "Schemas to check", { optional: true, placeholder: "public" }), activityField],
    secrets: [{ name: "password", label: "Password" }],
    source: (s) => s.name,
  },
  mysql: {
    label: "MySQL", group: "Databases", kind: "database", engine: "mysql", mapping: "MySQL account (user@host)",
    reads: "Accounts and their privileges (password hashes are never read), table names and a sampled check for personal data (counts only).",
    login: "CREATE USER 'complyos'@'%' IDENTIFIED BY '…' REQUIRE SSL;\nGRANT SELECT ON mysql.user TO 'complyos'@'%';  -- and mysql.db, mysql.tables_priv, mysql.columns_priv, mysql.role_edges, mysql.global_grants\nGRANT SELECT ON payroll.* TO 'complyos'@'%';",
    fields: [name("payroll"), ...db(3306)],
    secrets: [{ name: "password", label: "Password" }],
    source: (s) => "mysql:" + s.name,
  },
  sqlserver: {
    label: "SQL Server", group: "Databases", kind: "database", engine: "sqlserver", mapping: "SQL Server login",
    reads: "Logins, server and database permissions, table names and a sampled check for personal data (counts only).",
    login: "CREATE LOGIN complyos WITH PASSWORD = '…';\nGRANT VIEW ANY DEFINITION, CONNECT ANY DATABASE TO complyos;\n-- in each database to check: CREATE USER complyos FOR LOGIN complyos; ALTER ROLE db_datareader ADD MEMBER complyos;",
    fields: [name("payroll"), ...db(1433)],
    secrets: [{ name: "password", label: "Password" }],
    source: (s) => "sqlserver:" + s.name,
  },
};
const HR = Object.keys(providers).filter((p) => providers[p].kind === "hr");

export function catalog(env = process.env) {
  return {
    privateNetwork: privateNetworkAllowed(env),
    egress: (env.COMPLYOS_EGRESS_IPS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    systems: Object.fromEntries(Object.entries(providers).map(([id, p]) => [id, {
      label: p.label, group: p.group, kind: p.kind, reads: p.reads, steps: p.steps ?? null, note: p.note ?? null, login: p.login ?? null,
      mapping: p.mapping ?? null, activity: p.activity ?? null,
      fields: p.fields.map(({ name: n, label, optional, placeholder, choices }) => ({ name: n, label, optional: Boolean(optional), placeholder: placeholder ?? null, choices: choices ?? null })),
      secrets: p.secrets.map(({ name: n, label }) => ({ name: n, label })),
    }])),
  };
}

export function validateInput(provider, input, env = process.env) {
  const p = providers[provider];
  if (!p) throw new ConnectionError("Unknown system");
  const settings = {}, secrets = {};
  for (const [list, into] of [[p.fields, settings], [p.secrets, secrets]]) {
    for (const f of list) {
      const value = typeof input?.[f.name] === "string" ? input[f.name].trim() : "";
      if (!value) {
        if (f.optional) continue;
        throw new ConnectionError(f.label + " is required");
      }
      if (value.length > 4000) throw new ConnectionError(f.label + " is too long");
      if (f.pattern && !f.pattern.test(value)) throw new ConnectionError(f.label + " is not valid");
      if (f.choices && !f.choices.some(([v]) => v === value)) throw new ConnectionError(f.label + " is not valid");
      try {
        if (f.url) publicHttpsOrigin(value, f.label, env);
        if (f.name === "host") checkHostSyntax(value, "Host", env);
      } catch (e) {
        throw new ConnectionError(e.message);
      }
      into[f.name] = value;
    }
  }
  if (settings.port && (Number(settings.port) < 1 || Number(settings.port) > 65535)) throw new ConnectionError("Port is not valid");
  if (settings.tls === "none" && !privateNetworkAllowed(env)) throw new ConnectionError("A database reached over the internet must use encryption (TLS)");
  return { settings, secrets };
}

// Zoho's generated code is short-lived: exchange it once for a refresh token, which is what is stored.
export async function prepareSecret(provider, settings, secrets, send) {
  if (provider !== "zoho-people") return secrets;
  const accounts = `https://accounts.zoho.${settings.region}`;
  const res = await send(new URL("/oauth/v2/token", accounts), {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: secrets.code, client_id: secrets.clientId, client_secret: secrets.clientSecret }).toString(),
    redirect: "error", signal: AbortSignal.timeout(20000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.refresh_token)
    throw new ConnectionError("Zoho did not accept the code (" + String(body.error ?? "HTTP " + res.status).slice(0, 60) + "). Codes last 10 minutes; generate a new one and try again.");
  return { clientId: secrets.clientId, clientSecret: secrets.clientSecret, refreshToken: body.refresh_token };
}

export async function accessToken(provider, settings, secret, send, scope = "https://graph.microsoft.com/.default") {
  if (provider === "entra" || provider === "m365") {
    const res = await send(MS_TOKEN(settings.tenant), {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: settings.clientId, client_secret: secret.clientSecret, scope }).toString(),
      redirect: "error", signal: AbortSignal.timeout(30000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) {
      const hint = /AADSTS7000215|invalid_client/.test(JSON.stringify(body)) ? "the client secret is wrong or expired"
        : /AADSTS700016/.test(JSON.stringify(body)) ? "the application (client) ID is not in this tenant"
        : /AADSTS90002|AADSTS900023/.test(JSON.stringify(body)) ? "the tenant ID is wrong" : body.error ?? "HTTP " + res.status;
      throw new Error("Microsoft refused the app credentials: " + hint);
    }
    return body.access_token;
  }
  return secret.token;
}

// ---- Storage -----------------------------------------------------------------------------------

const context = (organization, id) => organization + ":" + id;
const audit = (db, organization, actor, action, target, detail = {}) =>
  db.query("INSERT INTO admin_events(organization_id,actor,action,target,detail) VALUES ($1,$2,$3,$4,$5)", [organization, actor, action, target, JSON.stringify(detail)]);
const uuid = (id) => {
  if (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new ConnectionError("Connection not found", 404);
  return id;
};

export async function createConnection(admin, provider, settings, secrets, { env = process.env, send = fetch } = {}) {
  if (!vaultConfigured(env)) throw new ConnectionError("This server has no COMPLYOS_SECRET_KEY, so it cannot store credentials. Ask the person who runs ComplyOS to set it.", 409);
  const p = providers[provider];
  let source;
  try {
    source = p.source(settings);
  } catch (e) {
    throw new ConnectionError(e.message);
  }
  const secret = await prepareSecret(provider, settings, secrets, send);
  const id = randomUUID();
  const sealed = sealSecret(secret, context(admin.organization_id, id), env);
  return organizationTransaction("assessment", admin.organization_id, async (db) => {
    if (p.kind === "hr") await db.query("UPDATE managed_connections SET revoked_at=clock_timestamp() WHERE organization_id=$1 AND provider = ANY($2) AND revoked_at IS NULL", [admin.organization_id, HR]);
    // A reconnect replaces the earlier connection for the same system.
    await db.query("UPDATE managed_connections SET revoked_at=clock_timestamp() WHERE organization_id=$1 AND source=$2 AND revoked_at IS NULL", [admin.organization_id, source]);
    await db.query(
      `INSERT INTO managed_connections(organization_id,id,provider,source,label,auth,settings,secret,created_by) VALUES ($1,$2,$3,$4,$5,'token',$6,$7,$8)`,
      [admin.organization_id, id, provider, source, p.label, JSON.stringify(settings), sealed, admin.name],
    );
    await audit(db, admin.organization_id, admin.name, "connect_system", source, { provider });
    return { id, source };
  });
}

export async function listConnections(organization) {
  return organizationTransaction("assessment", organization, async (db) => {
    const { rows } = await db.query(
      `SELECT c.id, c.provider, c.source, c.label, c.status, c.last_run_at, c.last_error, c.last_report_id, c.interval_minutes, c.next_run_at, c.created_by, c.created_at,
              (SELECT count(*)::int FROM jsonb_object_keys(coalesce(m.mapping,'{}'::jsonb))) AS mapped
       FROM managed_connections c LEFT JOIN connection_mappings m ON m.organization_id=c.organization_id AND m.source=c.source
       WHERE c.organization_id=$1 AND c.revoked_at IS NULL ORDER BY c.created_at`, [organization]);
    return rows.map((r) => ({ ...r, kind: providers[r.provider]?.kind, group: providers[r.provider]?.group, mappingLabel: providers[r.provider]?.mapping ?? null }));
  });
}

export async function removeConnection(admin, id) {
  uuid(id);
  return organizationTransaction("assessment", admin.organization_id, async (db) => {
    const { rows } = await db.query("UPDATE managed_connections SET revoked_at=clock_timestamp() WHERE organization_id=$1 AND id=$2 AND revoked_at IS NULL RETURNING source", [admin.organization_id, id]);
    if (!rows.length) throw new ConnectionError("Connection not found", 404);
    await audit(db, admin.organization_id, admin.name, "remove_connection", rows[0].source);
  });
}

export async function setMapping(admin, id, mapping) {
  uuid(id);
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping) || Object.keys(mapping).length > 100000 ||
      Object.entries(mapping).some(([k, v]) => typeof v !== "string" || !k || k.length > 200 || !v || v.length > 200))
    throw new ConnectionError('The mapping must be a JSON object of employee ID to account, e.g. {"EMP104":"jordan-lee"}');
  if (new Set(Object.values(mapping).map((v) => v.toLowerCase())).size !== Object.keys(mapping).length)
    throw new ConnectionError("An account is mapped to two employees");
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

async function checkUrls(settings, env) {
  for (const key of ["url", "reportUrl"]) if (settings[key]) await assertReachableHost(new URL(settings[key]).hostname, "Address", env);
}

function hrSettings(provider, settings, secret) {
  const o = { ...settings, ...secret };
  if (provider === "zoho-people")
    return { accounts: `https://accounts.zoho.${o.region}`, people: `https://people.zoho.${o.region}`, form: o.form, clientId: o.clientId, clientSecret: o.clientSecret, refreshToken: o.refreshToken, idField: o.idField, statusField: o.statusField };
  if (provider === "workday") return { reportUrl: o.reportUrl, user: o.user, password: o.password, idField: o.idField, statusField: o.statusField };
  return { url: o.url, apiKey: o.apiKey, datasetKey: o.datasetKey, user: o.user, password: o.password, idField: o.idField, statusField: o.statusField };
}
export async function readHrFeed(provider, settings, secret, send = fetch, env = process.env) {
  await checkUrls(settings, env);
  const s = hrSettings(provider, settings, secret);
  const feed = provider === "zoho-people" ? await collectZohoPeople(s, send) : provider === "workday" ? await collectWorkday(s, send) : await collectDarwinbox(s, send);
  if (!Array.isArray(feed.employees)) throw new Error("The HR system returned no employee list");
  return feed;
}

async function loadHr(organization, env, send) {
  const row = await organizationTransaction("assessment", organization, async (db) =>
    (await db.query("SELECT id, provider, settings, secret FROM managed_connections WHERE organization_id=$1 AND provider = ANY($2) AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1", [organization, HR])).rows[0]);
  if (!row) throw new ConnectionError("Connect your HR system first, so ComplyOS knows who has left");
  const feed = await readHrFeed(row.provider, row.settings, openSecret(row.secret, context(organization, row.id), env), send, env);
  return { hrObserved: feed.hrObserved, employees: feed.employees };
}

// A read-only database session for one check. The host is resolved and checked right before connecting.
export async function openDatabase(engine, settings, secret, env = process.env) {
  const host = await assertReachableHost(settings.host, "Database host", env);
  const port = Number(settings.port || { postgres: 5432, mysql: 3306, sqlserver: 1433 }[engine]);
  const verify = settings.tls !== "any";
  if (engine === "postgres") {
    const client = new pg.Client({
      host, port, database: settings.database, user: settings.user, password: secret.password,
      ssl: settings.tls === "none" ? false : { rejectUnauthorized: verify, servername: host }, connectionTimeoutMillis: 10000, statement_timeout: 30000,
      options: "-c default_transaction_read_only=on",
    });
    await client.connect();
    return { query: (sql, params) => client.query(sql, params), end: () => client.end() };
  }
  const url = `${engine}://${encodeURIComponent(settings.user)}:${encodeURIComponent(secret.password)}@${host}:${port}/${encodeURIComponent(settings.database)}`;
  if (engine === "mysql") {
    const { mysqlQuery } = await import("../connectors/mysql/connect.mjs");
    const db = await mysqlQuery(url, { readOnly: true, env: { MYSQL_TLS: verify ? "on" : "insecure" } });
    return { query: db.query, rows: true, end: db.end };
  }
  const { sqlserverQuery } = await import("../connectors/sqlserver/connect.mjs");
  const db = await sqlserverQuery(url, { env: { SQLSERVER_TLS: verify ? "" : "insecure" } });
  return { query: db.query, rows: true, end: db.end };
}

// Activity checks for an Entra ID or Microsoft 365 connection. People HR lists as having left are
// marked, so their sign-ins and downloads stand out. Failures are returned, not thrown, so the main
// check is still stored.
async function runActivity(row, secret, token, send, hr) {
  const left = new Set(hr.employees.filter((e) => e.status === "terminated").map((e) => String(e.id)));
  const mark = (list) => list.map((x) => ({ ...x, leaver: x.employeeId ? left.has(String(x.employeeId)) : false }));
  const relayName = "managed:" + row.source;
  try {
    let report;
    if (row.provider === "entra") {
      const { collectEntraSignIns } = await import("../connectors/activity/entra-signins.mjs");
      report = await collectEntraSignIns({ token, tenant: row.settings.tenant }, send);
      report.signIns = mark(report.signIns);
    } else {
      const { collectM365Downloads } = await import("../connectors/activity/m365-downloads.mjs");
      const manage = await accessToken(row.provider, row.settings, secret, send, "https://manage.office.com/.default");
      report = await collectM365Downloads({ token: manage, graphToken: token, tenant: row.settings.tenant }, send);
      report.downloads = mark(report.downloads);
    }
    report.hrObserved = hr.hrObserved;
    await storeActivity(row.organization_id, relayName, report);
    return { errors: report.errors.map((e) => "activity: " + e), summary: report.summary };
  } catch (e) {
    return { errors: ["activity: " + e.message] };
  }
}

async function runDatabase(organization, row, secret, env, relay) {
  const p = providers[row.provider];
  const conn = await openDatabase(p.engine, row.settings, secret, env);
  const out = {};
  try {
    const list = (v, d) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : d);
    let report;
    if (p.engine === "postgres") {
      const { classifyPostgres } = await import("../connectors/postgres/classify.mjs");
      report = await classifyPostgres(conn.query, { source: row.source, schemas: list(row.settings.schemas, ["public"]) });
    } else if (p.engine === "mysql") {
      const { classifyMysql } = await import("../connectors/mysql/classify.mjs");
      report = await classifyMysql(conn.query, { source: row.source, schemas: [row.settings.database] });
    } else {
      const { classifySqlServer } = await import("../connectors/sqlserver/classify.mjs");
      report = await classifySqlServer(conn.query, { source: row.source, databases: [row.settings.database] });
    }
    validateClassification(report);
    out.classification = await storeClassification(organization, relay.name, report);
    out.errors = [...(report.errors ?? [])];
    if (p.engine === "postgres" && row.settings.activity === "on") {
      const { collectPostgresReads } = await import("../connectors/activity/postgres-reads.mjs");
      const previous = (await previousActivity(organization, row.source, "reads"))?.totals ?? {};
      const { report: reads, totals } = await collectPostgresReads(conn.query, { source: row.source, previous, schemas: list(row.settings.schemas, ["public"]) });
      // The first run only records the totals: everything read before ComplyOS started watching is not counted.
      if (!previous.__at) reads.reads = [];
      await storeActivity(organization, relay.name, { ...reads, totals });
      out.errors.push(...reads.errors.map((e) => "activity: " + e));
    }
    // Leaver check for engines with accounts mapped to employees.
    if (p.mapping) {
      const mapping = await organizationTransaction("assessment", organization, async (db) =>
        (await db.query("SELECT mapping FROM connection_mappings WHERE organization_id=$1 AND source=$2", [organization, row.source])).rows[0]?.mapping);
      if (mapping && Object.keys(mapping).length) {
        const hr = await loadHr(organization, env, fetch);
        const leaver = p.engine === "mysql"
          ? await (await import("../connectors/mysql/index.mjs")).auditMysqlLeavers(hr, { source: row.source, mapping }, conn.query)
          : await (await import("../connectors/sqlserver/index.mjs")).auditSqlServerLeavers(hr, { source: row.source, mapping }, conn.query);
        validateLeaverReport(leaver);
        out.report = (await storeLeaverReport(relay, leaver)).id;
        out.errors.push(...leaver.errors);
      }
    }
  } finally {
    await conn.end().catch(() => {});
  }
  return out;
}

async function storeClassification(organization, submittedBy, report) {
  const { createHash } = await import("node:crypto");
  const payload = JSON.stringify(report);
  const id = createHash("sha256").update(payload).digest("hex");
  await organizationTransaction("assessment", organization, (db) => db.query(
    "INSERT INTO data_classifications(organization_id,id,system,source,observed_at,submitted_by,report) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING",
    [organization, id, report.system, report.source, report.observedAt, submittedBy, payload]));
  return id;
}

export const hide = (message, values) => values.filter((v) => typeof v === "string" && v.length >= 6).reduce((m, v) => m.split(v).join("[hidden]"), String(message)).slice(0, 400);

// Runs one connection now. Failures are recorded on the connection, never thrown to the caller.
export async function runConnection(organization, id, { env = process.env, send = fetch } = {}) {
  uuid(id);
  const row = await organizationTransaction("assessment", organization, async (db) =>
    (await db.query("SELECT * FROM managed_connections WHERE organization_id=$1 AND id=$2 AND revoked_at IS NULL", [organization, id])).rows[0]);
  if (!row) throw new ConnectionError("Connection not found", 404);
  const p = providers[row.provider];
  let secret = {};
  const finish = (fields) => organizationTransaction("assessment", organization, (db) => db.query(
    `UPDATE managed_connections SET status=$3, last_run_at=clock_timestamp(), last_error=$4, last_report_id=coalesce($5,last_report_id),
       next_run_at=clock_timestamp() + make_interval(mins => $6) WHERE organization_id=$1 AND id=$2`,
    [organization, id, fields.error ? "failing" : "ok", fields.error ?? null, fields.report ?? null, fields.error ? Math.min(row.interval_minutes, 60) : row.interval_minutes]));
  const secretsOf = () => [...Object.values(secret), row.settings?.clientId, row.settings?.user];
  try {
    secret = openSecret(row.secret, context(organization, id), env);
    const relay = { organization_id: organization, name: "managed:" + row.source, source: row.source };
    if (p.kind === "hr") {
      const feed = await readHrFeed(row.provider, row.settings, secret, send, env);
      await finish({});
      return { ok: true, summary: feed.employees.length + " employees, " + feed.employees.filter((e) => e.status === "terminated").length + " marked as having left" };
    }
    if (p.kind === "database") {
      const out = await runDatabase(organization, row, secret, env, relay);
      const error = out.errors.length ? hide("Incomplete collection: " + out.errors.slice(0, 5).join("; "), secretsOf()) : undefined;
      await finish({ report: out.report ?? out.classification, error });
      return { ok: !error, report: out.report ?? out.classification, ...(error ? { error } : { summary: "Data map updated" + (out.report ? " and leaver check stored" : "") }) };
    }
    await checkUrls(row.settings, env);
    const hr = await loadHr(organization, env, send);
    const token = await accessToken(row.provider, row.settings, secret, send);
    const scope = { hrObserved: hr.hrObserved, employees: hr.employees };
    let report, stored;
    if (p.kind === "sharing") {
      report = validateSharingReport(await scanSharing({ token, tenant: row.settings.tenant }, send));
      if (report.source !== row.source) throw new Error("The system reported a different source than this connection");
      stored = await storeSharingReview(relay, report);
    } else {
      if (row.provider === "github") {
        const mapping = await organizationTransaction("assessment", organization, async (db) =>
          (await db.query("SELECT mapping FROM connection_mappings WHERE organization_id=$1 AND source=$2", [organization, row.source])).rows[0]?.mapping ?? {});
        report = await auditGithubLeavers(scope, { org: row.settings.org, token, mapping, repos: false }, send);
      } else if (row.provider === "entra") report = await auditEntraLeavers(scope, { token, tenant: row.settings.tenant }, send);
      else report = await auditOktaLeavers(scope, { url: publicHttpsOrigin(row.settings.url, "Okta address", env), token, attribute: row.settings.attribute || "employeeNumber" }, send);
      report.errors = (report.errors ?? []).slice(0, 50);
      validateLeaverReport(report);
      if (report.source !== row.source) throw new Error("The system reported a different source than this connection");
      stored = await storeLeaverReport(relay, report);
    }
    if (row.settings.activity === "on") {
      const activity = await runActivity(row, secret, token, send, hr);
      report.errors = [...(report.errors ?? []), ...activity.errors];
      if (activity.summary) report.summary = { ...(report.summary ?? {}), activity: activity.summary };
    }
    // The checks report read failures (an expired token, a missing permission) inside the report
    // instead of throwing. Keep the report as evidence, but do not call the connection healthy.
    if (report.errors?.length) {
      const message = hide("Incomplete collection: " + report.errors.join("; "), [...secretsOf(), token]);
      await finish({ report: stored.id, error: message });
      return { ok: false, report: stored.id, error: message };
    }
    await finish({ report: stored.id });
    return { ok: true, report: stored.id, summary: report.summary };
  } catch (e) {
    const message = hide(e.message, secretsOf());
    await finish({ error: message }).catch(() => {});
    return { ok: false, error: message };
  }
}
