import { DENY_ALL_POLICY, denyAllDocument, parseAccountKey } from "./aws/index.mjs";
// Write actions run by the source-bound executor on the customer network, with
// credentials that only the executor holds. Each action re-checks its target first and
// does exactly one thing. They never delete users or data.

async function github(work, { token }, send) {
  const org = work.source.replace(/^github:/, "");
  const user = work.account;
  if (!/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(org) || !/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(user)) throw Error("Invalid GitHub target");
  const call = (method, path) =>
    send(new URL("https://api.github.com" + path), {
      method,
      headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + token, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "complyos-executor" },
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
  const o = encodeURIComponent(org), u = encodeURIComponent(user);
  const steps = [];
  const member = await call("GET", `/orgs/${o}/memberships/${u}`);
  if (member.status === 200) {
    const res = await call("DELETE", `/orgs/${o}/members/${u}`);
    if (res.status !== 204) throw Error("GitHub refused member removal with HTTP " + res.status);
    steps.push("removed organization membership and team access");
  } else if (member.status !== 404) throw Error("GitHub membership check failed with HTTP " + member.status);
  const collab = await call("DELETE", `/orgs/${o}/outside_collaborators/${u}`);
  if (collab.status === 204) steps.push("removed outside collaborator access");
  else if (![404, 422].includes(collab.status)) throw Error("GitHub refused collaborator removal with HTTP " + collab.status);
  // Pending repository invitations survive organization removal; cancel them too.
  let page = 1;
  for (;;) {
    const res = await call("GET", `/orgs/${o}/repos?type=all&per_page=100&page=${page}`);
    if (!res.ok) throw Error("GitHub repository list failed with HTTP " + res.status);
    const repos = await res.json();
    for (const repo of repos) {
      const inv = await call("GET", `/repos/${o}/${encodeURIComponent(repo.name)}/invitations?per_page=100`);
      if (!inv.ok) continue;
      for (const i of await inv.json())
        if (String(i.invitee?.login).toLowerCase() === user.toLowerCase()) {
          const del = await call("DELETE", `/repos/${o}/${encodeURIComponent(repo.name)}/invitations/${i.id}`);
          if (del.status === 204) steps.push("cancelled invitation to " + repo.name);
        }
    }
    if (repos.length < 100 || page++ >= 30) break;
  }
  return steps.length ? steps.join("; ") : "no access found at execution time";
}

async function aws(work, _creds, _send, run) {
  const account = work.source.replace(/^aws:/, "");
  const { iamUser, ssoUser } = parseAccountKey(work.account);
  if (!/^\d{12}$/.test(account)) throw Error("Invalid AWS target");
  if (iamUser !== undefined && !/^[\w+=,.@-]{1,64}$/.test(iamUser)) throw Error("Invalid IAM user");
  if (ssoUser !== undefined && !/^[\w+=,.@-]{1,128}$/.test(ssoUser)) throw Error("Invalid Identity Center user");
  const identity = await run(["sts", "get-caller-identity"]);
  if (identity.Account !== account) throw Error("Executor credentials belong to a different AWS account");
  const missing = (e) => /NoSuchEntity|ResourceNotFound/.test(String(e.stderr ?? e.message));
  const steps = [];
  if (iamUser) {
    let keys = [];
    try {
      keys = (await run(["iam", "list-access-keys", "--user-name", iamUser])).AccessKeyMetadata ?? [];
    } catch (e) {
      if (!missing(e)) throw e;
    }
    for (const key of keys.filter((k) => k.Status === "Active")) {
      await run(["iam", "update-access-key", "--user-name", iamUser, "--access-key-id", key.AccessKeyId, "--status", "Inactive"]);
      steps.push("deactivated access key …" + String(key.AccessKeyId).slice(-4));
    }
    try {
      await run(["iam", "delete-login-profile", "--user-name", iamUser]);
      steps.push("removed console password");
    } catch (e) {
      if (!missing(e)) throw e;
    }
    // Other credentials an IAM user can hold: deactivated, never deleted.
    const others = [
      ["list-service-specific-credentials", "ServiceSpecificCredentials", "ServiceSpecificCredentialId", "update-service-specific-credential", "--service-specific-credential-id", "service credential"],
      ["list-ssh-public-keys", "SSHPublicKeys", "SSHPublicKeyId", "update-ssh-public-key", "--ssh-public-key-id", "SSH key"],
      ["list-signing-certificates", "Certificates", "CertificateId", "update-signing-certificate", "--certificate-id", "signing certificate"],
    ];
    for (const [list, field, idField, update, flag, label] of others) {
      let items = [];
      try {
        items = (await run(["iam", list, "--user-name", iamUser]))[field] ?? [];
      } catch (e) {
        if (!missing(e)) throw e;
      }
      for (const item of items.filter((x) => x.Status === "Active")) {
        await run(["iam", update, "--user-name", iamUser, flag, item[idField], "--status", "Inactive"]);
        steps.push("deactivated " + label + " …" + String(item[idField]).slice(-4));
      }
    }
    // Deny-all inline policy: blocks every remaining path at once (assuming roles, session tokens,
    // anything not listed above). Reversible: delete the ComplyOSLeaverDenyAll policy.
    try {
      await run(["iam", "put-user-policy", "--user-name", iamUser, "--policy-name", DENY_ALL_POLICY, "--policy-document", denyAllDocument]);
      steps.push("added the " + DENY_ALL_POLICY + " policy");
    } catch (e) {
      if (!missing(e)) throw e;
    }
  }
  if (ssoUser) {
    const instance = (await run(["sso-admin", "list-instances"])).Instances?.[0];
    if (!instance) throw Error("No IAM Identity Center instance found");
    let userId;
    try {
      userId = (await run(["identitystore", "get-user-id", "--identity-store-id", instance.IdentityStoreId, "--alternate-identifier",
        JSON.stringify({ UniqueAttribute: { AttributePath: "userName", AttributeValue: ssoUser } })])).UserId;
    } catch (e) {
      if (!missing(e)) throw e;
    }
    if (userId) {
      const direct = (await run(["sso-admin", "list-account-assignments-for-principal", "--instance-arn", instance.InstanceArn,
        "--principal-id", userId, "--principal-type", "USER"])).AccountAssignments ?? [];
      for (const a of direct) {
        await run(["sso-admin", "delete-account-assignment", "--instance-arn", instance.InstanceArn, "--target-id", a.AccountId,
          "--target-type", "AWS_ACCOUNT", "--permission-set-arn", a.PermissionSetArn, "--principal-type", "USER", "--principal-id", userId]);
        steps.push("removed SSO assignment to account " + a.AccountId);
      }
      const memberships = (await run(["identitystore", "list-group-memberships-for-member", "--identity-store-id", instance.IdentityStoreId,
        "--member-id", JSON.stringify({ UserId: userId })])).GroupMemberships ?? [];
      for (const m of memberships) {
        await run(["identitystore", "delete-group-membership", "--identity-store-id", instance.IdentityStoreId, "--membership-id", m.MembershipId]);
        steps.push("removed from an Identity Center group");
      }
    }
  }
  return steps.length ? steps.join("; ") : "no active credentials or assignments found at execution time";
}

async function entra(work, { token }, send) {
  const id = work.account;
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw Error("Invalid Entra account ID");
  const call = (method, path, body) =>
    send(new URL("https://graph.microsoft.com/v1.0" + path), {
      method,
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
  const disable = await call("PATCH", "/users/" + id, { accountEnabled: false });
  if (disable.status !== 204) throw Error("Entra refused to disable the account with HTTP " + disable.status);
  const revoke = await call("POST", "/users/" + id + "/revokeSignInSessions");
  if (!revoke.ok) throw Error("Account disabled, but session revocation failed with HTTP " + revoke.status);
  return "disabled the account; revoked sign-in sessions";
}

async function m365(work, { token }, send) {
  const [driveId, itemId] = work.account.split("/");
  if (!/^[\w!-]{1,200}$/.test(driveId ?? "") || !/^[\w!-]{1,200}$/.test(itemId ?? "")) throw Error("Invalid file reference");
  const base = "https://graph.microsoft.com/v1.0/drives/" + encodeURIComponent(driveId) + "/items/" + encodeURIComponent(itemId) + "/permissions";
  const headers = { Authorization: "Bearer " + token };
  // Read the file's current permissions and remove only "Anyone with the link" links.
  const list = await send(new URL(base), { headers, redirect: "error", signal: AbortSignal.timeout(30000) });
  if (list.status === 404) return "file no longer exists";
  if (!list.ok) throw Error("Could not read file permissions: HTTP " + list.status);
  const anyone = ((await list.json()).value ?? []).filter((p) => p.link?.scope === "anonymous");
  for (const p of anyone) {
    const res = await send(new URL(base + "/" + encodeURIComponent(p.id)), { method: "DELETE", headers, redirect: "error", signal: AbortSignal.timeout(30000) });
    if (res.status !== 204 && res.status !== 404) throw Error("Microsoft 365 refused link removal with HTTP " + res.status);
  }
  return anyone.length ? "removed " + anyone.length + " anyone-with-the-link sharing link(s)" : "no public links found at execution time";
}

// MySQL: creds.mysql is a query function (sql, params) -> rows on the executor's own login.
async function mysql(work, creds) {
  if (typeof creds.mysql !== "function") throw Error("Configure MYSQL_EXECUTOR_URL");
  const { lockMysqlAccount } = await import("./mysql/index.mjs");
  return lockMysqlAccount(work.account, creds.mysql);
}

// SQL Server: creds.sqlserver is a query function on the executor's own login.
async function sqlserver(work, creds) {
  if (typeof creds.sqlserver !== "function") throw Error("Configure SQLSERVER_EXECUTOR_URL");
  const { disableSqlServerLogin } = await import("./sqlserver/index.mjs");
  return disableSqlServerLogin(work.account, creds.sqlserver);
}

async function okta(work, creds, send) {
  const { suspendOktaUser } = await import("./okta/index.mjs");
  return suspendOktaUser(work, { url: creds.oktaUrl, token: creds.token }, send);
}

// Active Directory: creds.directory is an LDAP directory bound as the executor's account.
async function ad(work, creds) {
  if (!creds.directory) throw Error("Configure AD_URL, AD_EXECUTOR_BIND_DN and AD_EXECUTOR_PASSWORD");
  const { disableAdAccount } = await import("./ad/index.mjs");
  return disableAdAccount(work.account, { baseDn: creds.baseDn }, creds.directory);
}

// Snowflake: creds.snowflake is a SQL API query function under the executor's role.
async function snowflake(work, creds) {
  if (typeof creds.snowflake !== "function") throw Error("Configure the Snowflake executor (SNOWFLAKE_EXECUTOR_USER and key)");
  const { disableSnowflakeUser } = await import("./snowflake/index.mjs");
  return disableSnowflakeUser(work.account, creds.snowflake);
}

const handlers = {
  "m365.remove_anyone_links": m365, "github.remove_member": github, "aws.disable_credentials": aws, "entra.disable_account": entra,
  "mysql.lock_account": mysql, "sqlserver.disable_login": sqlserver, "okta.suspend_user": okta, "ad.disable_account": ad, "snowflake.disable_user": snowflake };

export async function executeRemoval(work, creds, { send = fetch, run } = {}) {
  const handler = handlers[work.action];
  if (!handler) throw Error("Unsupported action " + work.action);
  return handler(work, creds, send, run);
}
