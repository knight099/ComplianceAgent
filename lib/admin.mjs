// Self-service administration for one organization: operators, relays, executors,
// connections and laptop enrollment. Only operators with the admin role may call these.
import { randomBytes, randomUUID } from "node:crypto";
import { organizationTransaction, scopedQuery } from "./store.mjs";
import { newSecret } from "./identities.mjs";
import { isGrantExecutor } from "./grant-executor-identity.mjs";

export class AdminError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function isAdmin(operator, env = process.env) {
  if (["named", "oidc", "saml"].includes(env.AUTH_MODE)) return operator.role === "admin";
  return false;
}

const name = (v) => typeof v === "string" && /^[A-Za-z0-9_.@+-]{1,120}$/.test(v);

// What each connection needs. {id} is replaced with what the admin typed.
export const connections = {
  postgres: {
    label: "PostgreSQL database and HR export", ask: "Source name, e.g. payroll-primary", pattern: /^[A-Za-z0-9_.-]{1,80}$/, source: (v) => v,
    read: "A PostgreSQL login with CONNECT on the database and default_transaction_read_only=on. ComplyOS reads only the privilege catalog.",
    env: ["SOURCE_DATABASE_URL=aws-sm:complyos/{id}-reader#url   (or vault:…, azure-kv:…, local:{id}-reader)"],
    command: "node relay/access-report.mjs /secure/policy.json /secure/hr-scope.json > review.json && curl --fail -H \"Authorization: Bearer $RELAY_TOKEN\" -H 'Content-Type: application/json' --data-binary @review.json \"$CONTROL_URL/api/v1/access-reviews\"",
    executor: "A separate PostgreSQL login allowed to REVOKE SELECT on the scoped tables (relay/execute-grant.mjs).",
  },
  github: {
    label: "GitHub organization", ask: "Organization name", pattern: /^[a-z\d](?:[a-z\d-]{0,38})$/i, source: (v) => "github:" + v,
    read: "A token with read:org (or a GitHub App with Members: read and Metadata: read).",
    env: ["GITHUB_ORG={id}", "GITHUB_TOKEN=aws-sm:complyos/github-reader#token   (or vault:…, azure-kv:…, local:github-reader)"],
    command: "node relay/github-access.mjs /secure/hr-scope.json /secure/github-logins.json --repos --upload",
    executor: "A token with admin:org (or a GitHub App with Members: write). Run node relay/remove-access.mjs.",
  },
  aws: {
    label: "AWS account", ask: "12-digit account ID", pattern: /^\d{12}$/, source: (v) => "aws:" + v,
    read: "AWS CLI credentials allowing iam:GetAccountAuthorizationDetails, iam:ListAccessKeys, iam:GetLoginProfile, iam:ListServiceSpecificCredentials, iam:ListSSHPublicKeys, iam:ListSigningCertificates; for --sso add sso:ListInstances, sso:ListAccountAssignmentsForPrincipal, identitystore:GetUserId, identitystore:ListGroupMembershipsForMember, identitystore:DescribeGroup; for --s3 add s3:ListAllMyBuckets, s3:GetBucketPolicy, s3:GetEncryptionConfiguration, s3:GetBucketPublicAccessBlock.",
    env: ["AWS_ACCOUNT_ID={id}", "AWS_PROFILE=complyos-read"],
    command: "node relay/aws-access.mjs /secure/hr-scope.json /secure/aws-identities.json --sso --s3 --upload",
    executor: "AWS CLI credentials allowing iam:UpdateAccessKey, iam:DeleteLoginProfile, iam:UpdateServiceSpecificCredential, iam:UpdateSSHPublicKey, iam:UpdateSigningCertificate, iam:PutUserPolicy (for the ComplyOSLeaverDenyAll policy only) and the matching List calls, sso:DeleteAccountAssignment, identitystore:DeleteGroupMembership, sts:GetCallerIdentity. Run node relay/remove-access.mjs.",
  },
  entra: {
    label: "Microsoft Entra ID tenant", ask: "Tenant domain or ID", pattern: /^[\w.-]{1,100}$/, source: (v) => "entra:" + v,
    read: "An app registration with the Microsoft Graph application permissions User.Read.All and Application.Read.All (for the app inventory), admin-consented.",
    env: ["ENTRA_TENANT={id}", "ENTRA_ACCESS_TOKEN=azure-kv:<your vault>/complyos-entra-reader   (or aws-sm:…, vault:…, local:…)"],
    command: "node relay/entra-access.mjs /secure/hr-scope.json --upload && node relay/entra-apps.mjs --upload",
    executor: "Graph permissions User.EnableDisableAccount.All and User.RevokeSessions.All. Run node relay/remove-access.mjs.",
  },
  m365: {
    label: "Microsoft 365 (SharePoint and OneDrive)", ask: "Tenant domain or ID", pattern: /^[\w.-]{1,100}$/, source: (v) => "m365:" + v,
    read: "An app registration with Graph application permissions Sites.Read.All and Files.Read.All (User.Read.All for OneDrive), admin-consented.",
    env: ["M365_TENANT={id}", "M365_ACCESS_TOKEN=azure-kv:<your vault>/complyos-m365-reader   (or aws-sm:…, vault:…, local:…)"],
    command: "node relay/m365-sharing.mjs --upload",
    executor: "Graph permission Files.ReadWrite.All. Run node relay/remove-access.mjs.",
  },
  mysql: {
    label: "MySQL database", ask: "Source name, e.g. payroll", pattern: /^[\w.-]{1,80}$/, source: (v) => "mysql:" + v,
    read: "A MySQL login with SELECT on mysql.user, mysql.db, mysql.tables_priv, mysql.columns_priv, mysql.role_edges and mysql.global_grants (privilege columns only; password hashes are never read), plus SELECT on the schemas to classify.",
    env: ["MYSQL_SOURCE=mysql:{id}", "MYSQL_URL=aws-sm:complyos/{id}-mysql-reader#url   (or vault:…, azure-kv:…, local:{id}-mysql)", "MYSQL_SCHEMAS=<schemas to classify>"],
    command: "node relay/mysql-access.mjs /secure/hr.csv /secure/mysql-accounts.json /secure/hr-scope.json --upload && node relay/classify-mysql.mjs --upload",
    executor: "A separate MySQL login with CREATE USER and CONNECTION_ADMIN (to lock accounts and end their sessions) and SELECT on mysql.user. Set MYSQL_EXECUTOR_URL and run node relay/remove-access.mjs.",
  },
  sqlserver: {
    label: "SQL Server", ask: "Source name, e.g. payroll", pattern: /^[\w.-]{1,80}$/, source: (v) => "sqlserver:" + v,
    read: "A SQL Server login with VIEW ANY DEFINITION and CONNECT ANY DATABASE (plus SELECT on the databases to classify). Password hashes are never read.",
    env: ["SQLSERVER_SOURCE=sqlserver:{id}", "SQLSERVER_URL=aws-sm:complyos/{id}-sqlserver-reader#url   (or vault:…, azure-kv:…, local:{id}-sqlserver)", "SQLSERVER_DATABASES=<databases to classify>"],
    command: "node relay/sqlserver-access.mjs /secure/hr.csv /secure/sqlserver-logins.json /secure/hr-scope.json --upload && node relay/classify-sqlserver.mjs --upload",
    executor: "A separate login with ALTER ANY LOGIN and ALTER ANY CONNECTION (to disable logins and end their sessions). Set SQLSERVER_EXECUTOR_URL and run node relay/remove-access.mjs.",
  },
  okta: {
    label: "Okta", ask: "Okta domain, e.g. acme.okta.com", pattern: /^[a-z0-9.-]{1,120}$/i, source: (v) => "okta:" + v.toLowerCase(),
    read: "An Okta API token from a read-only administrator (or an OAuth service app with okta.users.read and okta.groups.read). HR employee IDs in profile.employeeNumber (or set OKTA_EMPLOYEE_ATTRIBUTE).",
    env: ["OKTA_ORG_URL=https://{id}", "OKTA_API_TOKEN=aws-sm:complyos/okta-reader#token   (or vault:…, azure-kv:…, local:okta-reader)"],
    command: "node relay/okta-access.mjs /secure/hr.csv /secure/hr-scope.json --upload",
    executor: "A separate token with okta.users.manage (suspend users, clear sessions). Run node relay/remove-access.mjs.",
  },
  ad: {
    label: "Active Directory (on-premises)", ask: "Domain, e.g. corp.example.com", pattern: /^[a-z0-9.-]{1,120}$/i, source: (v) => "ad:" + v.toLowerCase(),
    read: "A domain service account (a normal domain user is enough to read accounts and group membership) and an ldaps:// address of a domain controller. HR employee IDs in employeeID (or set AD_EMPLOYEE_ATTRIBUTE).",
    env: ["AD_URL=ldaps://<domain controller>", "AD_SOURCE=ad:{id}", "AD_BASE_DN=<DC=…,DC=…>", "AD_BIND_DN=<service account DN>",
      "AD_BIND_PASSWORD=vault:secret/complyos/ad#password   (or aws-sm:…, azure-kv:…, local:ad-reader)"],
    command: "node relay/ad-access.mjs /secure/hr.csv /secure/hr-scope.json --upload",
    executor: "A separate account delegated only 'Write userAccountControl' on the user OUs (AD_EXECUTOR_BIND_DN, AD_EXECUTOR_PASSWORD). Run node relay/remove-access.mjs.",
  },
  snowflake: {
    label: "Snowflake", ask: "Account identifier, e.g. myorg-myaccount", pattern: /^[A-Za-z0-9_-]{1,64}(\.[A-Za-z0-9_-]{1,64}){0,3}$/, source: (v) => "snowflake:" + v.toLowerCase(),
    read: "A service user with key-pair authentication and a role with MANAGE GRANTS (SHOW USERS, SHOW GRANTS), plus USAGE and SELECT on the databases to classify and a small warehouse.",
    env: ["SNOWFLAKE_ACCOUNT={id}", "SNOWFLAKE_SOURCE=snowflake:{id}", "SNOWFLAKE_USER=COMPLYOS_READER", "SNOWFLAKE_ROLE=COMPLYOS_READ", "SNOWFLAKE_WAREHOUSE=COMPLYOS_WH",
      "SNOWFLAKE_PRIVATE_KEY=aws-sm:complyos/snowflake-reader#private_key   (or vault:…, azure-kv:…, local:snowflake-reader)", "SNOWFLAKE_DATABASES=<databases to classify>"],
    command: "node relay/snowflake.mjs leavers /secure/hr.csv /secure/snowflake-users.json /secure/hr-scope.json --upload && node relay/snowflake.mjs classify --upload",
    executor: "A separate service user whose role can modify users (usually USERADMIN): SNOWFLAKE_EXECUTOR_USER, SNOWFLAKE_EXECUTOR_KEY, SNOWFLAKE_EXECUTOR_ROLE. Run node relay/remove-access.mjs.",
  },
  workday: {
    label: "Workday (HR)", ask: "Tenant name, e.g. acme", pattern: /^[\w.-]{1,80}$/, source: (v) => "workday:" + v,
    read: "A custom report published as a web service (RaaS) with Employee ID, worker status and job profile, readable by an Integration System User. ComplyOS keeps only those three fields.",
    env: ["WORKDAY_REPORT_URL=https://<host>/ccx/service/customreport2/{id}/<owner>/<report>", "WORKDAY_USER=<Integration System User>", "WORKDAY_PASSWORD=vault:secret/complyos/workday#password   (or aws-sm:…, azure-kv:…, local:workday)"],
    command: "node relay/entra-access.mjs workday /secure/hr-scope.json --upload   (any relay command takes workday <scope.json> in place of an HR export)",
    executor: null,
  },
  darwinbox: {
    label: "Darwinbox (HR)", ask: "Tenant name, e.g. acme", pattern: /^[\w.-]{1,80}$/, source: (v) => "darwinbox:" + v,
    read: "The employee master API with the API key and dataset key Darwinbox issues. ComplyOS keeps only employee ID, status and designation.",
    env: ["DARWINBOX_URL=<employee API address of your tenant>", "DARWINBOX_API_KEY=aws-sm:complyos/darwinbox#api_key", "DARWINBOX_DATASET_KEY=aws-sm:complyos/darwinbox#dataset_key",
      "DARWINBOX_USER=…", "DARWINBOX_PASSWORD=aws-sm:complyos/darwinbox#password"],
    command: "node relay/entra-access.mjs darwinbox /secure/hr-scope.json --upload   (any relay command takes darwinbox <scope.json> in place of an HR export)",
    executor: null,
  },
  manageengine: {
    label: "ManageEngine Endpoint Central (laptops)", ask: "Server host name, e.g. endpointcentral.example.com", pattern: /^[a-z0-9.-]{1,120}$/i,
    source: (v) => "manageengine:" + v.toLowerCase(),
    read: "On-premises: an API key from a technician with read-only (Guest) role. Cloud: a Zoho OAuth client with scopes DesktopCentralCloud.Inventory.READ and DesktopCentralCloud.Common.READ, and a refresh token.",
    env: ["ME_URL=https://{id}", "ME_SOURCE=manageengine:{id}",
      "ME_API_KEY=vault:secret/complyos/manageengine#key   (or aws-sm:…, azure-kv:…, local:manageengine)",
      "# Cloud instead of ME_API_KEY: ME_ZOHO_REFRESH_TOKEN=aws-sm:complyos/manageengine#refresh ME_ZOHO_CLIENT_ID=… ME_ZOHO_CLIENT_SECRET=aws-sm:complyos/manageengine#secret ME_ZOHO_ACCOUNTS_URL=https://accounts.zoho.in"],
    command: "node relay/manageengine.mjs --upload",
    executor: null,
  },
  jamf: {
    label: "Jamf Pro (Macs)", ask: "Jamf host, e.g. acme.jamfcloud.com", pattern: /^[a-z0-9.-]{1,120}$/i, source: (v) => "jamf:" + v.toLowerCase(),
    read: "A Jamf Pro API client with a role that has Read Computers only.",
    env: ["JAMF_URL=https://{id}", "JAMF_SOURCE=jamf:{id}", "JAMF_CLIENT_ID=…", "JAMF_CLIENT_SECRET=vault:secret/complyos/jamf#secret   (or aws-sm:…, azure-kv:…, local:jamf)"],
    command: "node relay/endpoints.mjs jamf --upload",
    executor: null,
  },
  crowdstrike: {
    label: "CrowdStrike Falcon (sensor coverage)", ask: "Falcon cloud: us1, us2, eu1 or gov1", pattern: /^(us1|us2|eu1|gov1)$/, source: (v) => "crowdstrike:" + v,
    read: "A Falcon API client with Hosts: Read only. Falcon shows which laptops have the sensor and when it last reported; it does not report disk encryption.",
    env: ["FALCON_CLOUD={id}", "FALCON_CLIENT_ID=…", "FALCON_CLIENT_SECRET=aws-sm:complyos/falcon#secret   (or vault:…, azure-kv:…, local:falcon)"],
    command: "node relay/endpoints.mjs crowdstrike --upload",
    executor: null,
  },
  "zoho-people": {
    label: "Zoho People (HR)", ask: "Zoho organization name, e.g. contoso", pattern: /^[A-Za-z0-9_.-]{1,80}$/, source: (v) => "zoho-people:" + v,
    read: "A Zoho OAuth client with scope ZOHOPEOPLE.forms.READ and a refresh token. ComplyOS keeps only employee ID, status and designation.",
    env: ["ZOHO_PEOPLE_URL=https://people.zoho.in   (or .com, .eu)", "ZOHO_ACCOUNTS_URL=https://accounts.zoho.in",
      "ZOHO_CLIENT_ID=…", "ZOHO_CLIENT_SECRET=aws-sm:complyos/zoho-people#secret   (or vault:…, azure-kv:…, local:zoho-people)",
      "ZOHO_REFRESH_TOKEN=aws-sm:complyos/zoho-people#refresh",
      "# Optional: ZOHO_PEOPLE_LEAVER_STATUSES=terminated,resigned,exit  ZOHO_PEOPLE_ACTIVE_STATUSES=active,on notice"],
    command: "node relay/entra-access.mjs zoho-people /secure/hr-scope.json --upload   (any relay command takes zoho-people <scope.json> in place of an HR export)",
    executor: null,
  },
};

export async function listIdentities(organization) {
  const { rows } = await scopedQuery("assessment", organization, "SELECT * FROM public.org_identities()", []);
  return rows;
}

async function record(db, organization, actor, action, target, detail = {}) {
  await db.query("INSERT INTO admin_events(organization_id,actor,action,target,detail) VALUES ($1,$2,$3,$4,$5)",
    [organization, actor, action, target, JSON.stringify(detail)]);
}

async function issueIdentity(admin, { kind, name: n, source = null, role = null, canApprove = false, executor = false }) {
  if (!name(n)) throw new AdminError("Names may use letters, digits and . _ - @ + (up to 120), for example an email address");
  const { secret, secretHash } = newSecret();
  try {
    await organizationTransaction("assessment", admin.organization_id, async (db) => {
      await db.query("SELECT public.org_issue_identity($1,$2,$3,$4,$5,$6,$7,$8)",
        [kind, n, source, role, canApprove, executor, secretHash, admin.name]);
      await record(db, admin.organization_id, admin.name, "issue_" + kind, n, { source, role, canApprove, executor });
    });
  } catch (e) {
    if (e.code === "23505") throw new AdminError("That name is already in use", 409);
    if (e.code === "22023") throw new AdminError("Invalid identity settings");
    throw e;
  }
  return secret;
}

// Raising privileges (the admin role, or the right to approve removals) needs a second
// administrator. One admin alone could otherwise create a second account, or grant rights to
// one they control, and approve their own removals. Lowering privileges applies at once.
const raises = (current, role, canApprove) =>
  (role === "admin" && current.role !== "admin") || (canApprove === true && current.can_approve !== true);

async function requestPrivilege(db, admin, target, role, canApprove) {
  const { rows } = await db.query(
    `INSERT INTO privilege_requests(organization_id,id,target,role,can_approve,requested_by) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (organization_id, target) WHERE state='pending' DO NOTHING RETURNING id`,
    [admin.organization_id, randomUUID(), target, role, canApprove === true, admin.name]);
  if (!rows.length) throw new AdminError("A change for this person is already waiting for a second administrator", 409);
  await record(db, admin.organization_id, admin.name, "request_privilege", target, { role, canApprove: canApprove === true });
  return rows[0].id;
}

export async function inviteOperator(admin, { name: n, role, canApprove }, env = process.env) {
  if (env.AUTH_MODE === "oidc") throw new AdminError("Operators sign in through your identity provider; add them there");
  if (!["reviewer", "analyst", "admin"].includes(role)) throw new AdminError("Role must be reviewer, analyst or admin");
  const elevated = role === "admin" || canApprove === true;
  // The account starts without the raised privileges; they apply once a second admin confirms.
  const secret = await issueIdentity(admin, { kind: "operator", name: n, role: role === "admin" ? "analyst" : role, canApprove: false });
  let pending = null;
  if (elevated)
    pending = await organizationTransaction("assessment", admin.organization_id, (db) => requestPrivilege(db, admin, n, role, canApprove));
  return { name: n, password: secret, pendingRequest: pending };
}

export async function updateOperator(admin, { name: n, role, canApprove }, env = process.env) {
  if (env.AUTH_MODE === "oidc") throw new AdminError("Operator roles come from your identity provider");
  if (n === admin.name && role !== "admin") throw new AdminError("You cannot remove your own admin role");
  if (!["reviewer", "analyst", "admin"].includes(role)) throw new AdminError("Role must be reviewer, analyst or admin");
  return organizationTransaction("assessment", admin.organization_id, async (db) => {
    const { rows: [current] } = await db.query(
      "SELECT role, can_approve FROM public.org_identities() WHERE kind='operator' AND name=$1 AND revoked_at IS NULL", [n]);
    if (!current) throw new AdminError("Active operator not found", 404);
    if (raises(current, role, canApprove)) {
      const id = await requestPrivilege(db, admin, n, role, canApprove);
      return { name: n, pendingRequest: id, message: "Waiting for a second administrator to confirm" };
    }
    const { rows } = await db.query("SELECT public.org_update_operator($1,$2,$3) AS ok", [n, role, canApprove === true]);
    if (!rows[0].ok) throw new AdminError("Active operator not found", 404);
    await record(db, admin.organization_id, admin.name, "update_operator", n, { role, canApprove });
    return { name: n, role, canApprove: canApprove === true };
  });
}

export async function listPrivilegeRequests(organization) {
  const { rows } = await scopedQuery("assessment", organization,
    `SELECT id, target, role, can_approve, requested_by, requested_at, state, decided_by, decided_at FROM privilege_requests
     WHERE organization_id=$1 ORDER BY requested_at DESC LIMIT 50`, [organization]);
  return rows;
}

// A different administrator confirms or cancels a pending request. The requester can cancel it.
export async function decidePrivilege(admin, { id, decision }) {
  if (!["confirm", "cancel"].includes(decision)) throw new AdminError("Decision must be confirm or cancel");
  return organizationTransaction("assessment", admin.organization_id, async (db) => {
    const { rows: [r] } = await db.query(
      "SELECT * FROM privilege_requests WHERE organization_id=$1 AND id=$2 AND state='pending' FOR UPDATE", [admin.organization_id, id]);
    if (!r) throw new AdminError("No pending request", 404);
    if (decision === "confirm") {
      if (r.requested_by === admin.name) throw new AdminError("A second administrator must confirm this change", 403);
      if (r.target === admin.name) throw new AdminError("You cannot confirm a change to your own account", 403);
      const { rows } = await db.query("SELECT public.org_update_operator($1,$2,$3) AS ok", [r.target, r.role, r.can_approve]);
      if (!rows[0].ok) throw new AdminError("Active operator not found", 404);
    }
    await db.query("UPDATE privilege_requests SET state=$3, decided_by=$4, decided_at=clock_timestamp() WHERE organization_id=$1 AND id=$2",
      [admin.organization_id, id, decision === "confirm" ? "confirmed" : "cancelled", admin.name]);
    await record(db, admin.organization_id, admin.name, decision + "_privilege", r.target, { role: r.role, canApprove: r.can_approve, requestedBy: r.requested_by });
    return { target: r.target, state: decision === "confirm" ? "confirmed" : "cancelled" };
  });
}

export async function revokeIdentity(admin, { kind, name: n }) {
  if (!["operator", "relay"].includes(kind)) throw new AdminError("Unknown identity kind");
  if (kind === "operator" && n === admin.name) throw new AdminError("You cannot revoke your own access");
  const ok = await organizationTransaction("assessment", admin.organization_id, async (db) => {
    const { rows } = await db.query("SELECT public.org_revoke_identity($1,$2) AS ok", [kind, n]);
    if (rows[0].ok) await record(db, admin.organization_id, admin.name, "revoke_" + kind, n);
    return rows[0].ok;
  });
  if (!ok) throw new AdminError("Active identity not found", 404);
  return { revoked: n };
}

export async function connectSystem(admin, { system, value, executor }) {
  const c = connections[system];
  if (!c) throw new AdminError("Unknown system");
  if (typeof value !== "string" || !c.pattern.test(value)) throw new AdminError("Enter a valid value: " + c.ask);
  if (executor && !c.executor) throw new AdminError(c.label + " is read-only; it has no executor");
  const source = c.source(value);
  const base = (system + "-" + value).toLowerCase().replace(/[^a-z0-9_.-]/g, "-").slice(0, 60);
  const relayName = base + "-reader";
  const relayToken = await issueIdentity(admin, { kind: "relay", name: relayName, source });
  let executorToken = null;
  if (executor) executorToken = await issueIdentity(admin, { kind: "relay", name: base + "-executor", source, executor: true });
  const fill = (s) => s.replaceAll("{id}", value);
  return {
    system, source, relayName, relayToken,
    executorName: executor ? base + "-executor" : null, executorToken,
    read: c.read, executorNeeds: c.executor,
    env: ["CONTROL_URL=<this ComplyOS address>", "RELAY_TOKEN=" + relayToken, ...c.env.map(fill)],
    command: fill(c.command),
  };
}

// Laptop enrollment writes the same registry the device upload route reads.
export async function enrollLaptop(admin, { device, owner, folders }, env = process.env) {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(device ?? "")) throw new AdminError("Device names may use letters, digits, dash and underscore");
  if (owner !== undefined && owner !== "" && (typeof owner !== "string" || owner.length > 200)) throw new AdminError("Invalid owner");
  const key = randomBytes(32).toString("hex");
  try {
    // The key and its audit record are written together.
    await organizationTransaction("assessment", admin.organization_id, async (db) => {
      await db.query("INSERT INTO device_keys(device,organization_id,key,enrolled_by) VALUES ($1,$2,$3,$4)", [device, admin.organization_id, key, admin.name]);
      await record(db, admin.organization_id, admin.name, "enroll_laptop", device, { owner: owner || null });
    });
  } catch (e) {
    if (e.code === "23505") throw new AdminError("This laptop is already enrolled in your organization", 409);
    throw e;
  }
  const roots = Array.isArray(folders) ? folders.filter((f) => typeof f === "string" && f.trim()).slice(0, 20) : [];
  return {
    device: device,
    key,
    owner: owner || undefined,
    url: (env.PUBLIC_URL ? env.PUBLIC_URL.replace(/\/$/, "") : "https://<this ComplyOS address>") + "/api/device",
    ...(roots.length ? { content_scan: { roots, ocr: false, paths: "relative" } } : {}),
  };
}

export async function listLaptops(organization) {
  const { rows } = await scopedQuery("assessment", organization,
    "SELECT device, enrolled_by, enrolled_at, revoked_at FROM device_keys WHERE organization_id=$1 ORDER BY device", [organization]);
  return rows;
}

// A revoked laptop's uploads are refused at once (lost, stolen or returned machines).
export async function revokeLaptop(admin, { device }) {
  if (typeof device !== "string" || !device) throw new AdminError("Choose a laptop");
  return organizationTransaction("assessment", admin.organization_id, async (db) => {
    const r = await db.query("UPDATE device_keys SET revoked_at=clock_timestamp() WHERE organization_id=$1 AND device=$2 AND revoked_at IS NULL",
      [admin.organization_id, device]);
    if (!r.rowCount) throw new AdminError("Active laptop not found", 404);
    await record(db, admin.organization_id, admin.name, "revoke_laptop", device);
    return { revoked: device };
  });
}

export async function connectionStatus(organization) {
  const identities = await listIdentities(organization);
  const q = (sql) => scopedQuery("assessment", organization, sql, [organization]).then((r) => r.rows);
  const [leaver, sharing, reviews] = await Promise.all([
    q("SELECT source, max(observed_at) AS at FROM leaver_access_reports WHERE organization_id=$1 GROUP BY source"),
    q("SELECT source, max(observed_at) AS at FROM sharing_reviews WHERE organization_id=$1 GROUP BY source"),
    q("SELECT source, max(observed_at) AS at FROM access_reviews WHERE organization_id=$1 GROUP BY source"),
  ]);
  const last = new Map();
  for (const r of [...leaver, ...sharing, ...reviews])
    if (!last.has(r.source) || new Date(r.at) > new Date(last.get(r.source))) last.set(r.source, r.at);
  const relays = identities.filter((i) => i.kind === "relay" && !i.revoked_at)
    .map((r) => ({ ...r, executor: isGrantExecutor({ ...r, organization_id: organization }) }));
  const sources = [...new Set(relays.map((r) => r.source))];
  return sources.map((source) => {
    const system = Object.keys(connections).find((k) => k !== "postgres" && source.startsWith(k + ":")) ?? "postgres";
    return {
      system, source, label: connections[system].label,
      readers: relays.filter((r) => r.source === source && !r.executor).map((r) => r.name),
      executors: relays.filter((r) => r.source === source && r.executor).map((r) => r.name),
      lastCollected: last.get(source) ?? null,
    };
  });
}

export async function adminEvents(organization) {
  const { rows } = await scopedQuery("assessment", organization,
    "SELECT actor, action, target, detail, recorded_at FROM admin_events WHERE organization_id=$1 ORDER BY recorded_at DESC LIMIT 100", [organization]);
  return rows;
}
