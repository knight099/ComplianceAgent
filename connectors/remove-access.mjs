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
  return steps.length ? steps.join("; ") : "no access found at execution time";
}

async function aws(work, _creds, _send, run) {
  const account = work.source.replace(/^aws:/, "");
  const user = work.account;
  if (!/^\d{12}$/.test(account) || !/^[\w+=,.@-]{1,64}$/.test(user)) throw Error("Invalid AWS target");
  const identity = await run(["sts", "get-caller-identity"]);
  if (identity.Account !== account) throw Error("Executor credentials belong to a different AWS account");
  const steps = [];
  const keys = (await run(["iam", "list-access-keys", "--user-name", user])).AccessKeyMetadata ?? [];
  for (const key of keys.filter((k) => k.Status === "Active")) {
    await run(["iam", "update-access-key", "--user-name", user, "--access-key-id", key.AccessKeyId, "--status", "Inactive"]);
    steps.push("deactivated access key …" + String(key.AccessKeyId).slice(-4));
  }
  try {
    await run(["iam", "delete-login-profile", "--user-name", user]);
    steps.push("removed console password");
  } catch (e) {
    if (!/NoSuchEntity/.test(String(e.stderr ?? e.message))) throw e;
  }
  return steps.length ? steps.join("; ") : "no active credentials found at execution time";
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

const handlers = {
  "m365.remove_anyone_links": m365, "github.remove_member": github, "aws.disable_credentials": aws, "entra.disable_account": entra };

export async function executeRemoval(work, creds, { send = fetch, run } = {}) {
  const handler = handlers[work.action];
  if (!handler) throw Error("Unsupported action " + work.action);
  return handler(work, creds, send, run);
}
