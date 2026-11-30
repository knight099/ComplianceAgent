// Read-only GitHub organization access check for people who have left.
// Needs a token with read:org (classic) or "Members: read" (fine-grained / GitHub App).
// Reads organization members, outside collaborators, pending invitations and team
// membership. It never changes anything in GitHub.

import { format, summarize } from "../../lib/leaver-access-contract.mjs";

const api = "https://api.github.com";
const maxPages = 200;

function nextLink(header) {
  const match = header?.split(",").find((part) => /rel="next"/.test(part));
  return match ? match.slice(match.indexOf("<") + 1, match.indexOf(">")) : null;
}

async function readAll(path, token, send) {
  const rows = [];
  let url = api + path + (path.includes("?") ? "&" : "?") + "per_page=100";
  for (let page = 0; url; page++) {
    const parsed = new URL(url);
    if (parsed.origin !== api || page >= maxPages) throw Error("Invalid GitHub continuation");
    const response = await send(parsed, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + token,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "complyos-relay",
      },
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw Error("GitHub read failed with HTTP " + response.status);
    const body = await response.json();
    if (!Array.isArray(body)) throw Error("Invalid GitHub page");
    rows.push(...body);
    url = nextLink(response.headers.get("link"));
  }
  return rows;
}

const loginOf = (row) => (typeof row?.login === "string" ? row.login.toLowerCase() : null);

export function validateMapping(mapping) {
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping))
    throw Error("Supply a JSON object mapping employee IDs to GitHub logins");
  const seen = new Map();
  for (const [employee, login] of Object.entries(mapping)) {
    if (typeof login !== "string" || !/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(login))
      throw Error("Invalid GitHub login for " + employee);
    const key = login.toLowerCase();
    if (seen.has(key)) throw Error("GitHub login " + login + " is mapped to two employees");
    seen.set(key, employee);
  }
  return mapping;
}

export async function auditGithubLeavers(scope, { org, token, mapping, repos = false, maxRepos = 3000 }, send = fetch) {
  if (!/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(org ?? "")) throw Error("Invalid GitHub organization");
  if (!token) throw Error("Configure GITHUB_TOKEN");
  validateMapping(mapping);
  const leavers = scope.employees.filter((e) => e.status === "terminated");
  const observedAt = new Date().toISOString();
  const coverage = { members: false, outsideCollaborators: false, invitations: false, teams: false, ...(repos ? { repositories: false } : {}) };
  const access = new Map(); // login -> [paths]
  const add = (login, path) => {
    if (!login) return;
    access.set(login, [...(access.get(login) ?? []), path]);
  };
  const errors = [];
  async function step(name, work) {
    try {
      await work();
      coverage[name] = true;
    } catch (error) {
      errors.push(name + ": " + error.message);
    }
  }
  const o = encodeURIComponent(org);
  await step("members", async () => {
    for (const row of await readAll(`/orgs/${o}/members`, token, send)) add(loginOf(row), "Organization member");
  });
  await step("outsideCollaborators", async () => {
    for (const row of await readAll(`/orgs/${o}/outside_collaborators`, token, send))
      add(loginOf(row), "Outside collaborator on organization repositories");
  });
  await step("invitations", async () => {
    for (const row of await readAll(`/orgs/${o}/invitations`, token, send))
      add(loginOf(row), "Pending organization invitation");
  });
  const leaverLogins = new Set(
    leavers.map((e) => mapping[e.id]?.toLowerCase()).filter(Boolean),
  );
  await step("teams", async () => {
    const teams = await readAll(`/orgs/${o}/teams`, token, send);
    for (const team of teams) {
      if (typeof team?.slug !== "string") throw Error("Invalid team record");
      const members = await readAll(`/orgs/${o}/teams/${encodeURIComponent(team.slug)}/members`, token, send);
      for (const row of members) {
        const login = loginOf(row);
        if (leaverLogins.has(login)) add(login, "Team " + (team.name ?? team.slug));
      }
    }
  });

  // Repository level: direct collaborators and pending repository invitations.
  if (repos)
    await step("repositories", async () => {
      const list = await readAll(`/orgs/${o}/repos?type=all`, token, send);
      if (list.length > maxRepos) throw Error("More than " + maxRepos + " repositories; checked none");
      for (const repo of list) {
        if (typeof repo?.name !== "string") throw Error("Invalid repository record");
        const r = encodeURIComponent(repo.name);
        for (const row of await readAll(`/repos/${o}/${r}/collaborators?affiliation=direct`, token, send)) {
          const login = loginOf(row);
          if (leaverLogins.has(login)) add(login, "Direct " + (row.role_name ?? "access") + " on repository " + repo.name);
        }
        for (const inv of await readAll(`/repos/${o}/${r}/invitations`, token, send)) {
          const login = loginOf(inv.invitee);
          if (leaverLogins.has(login)) add(login, "Pending invitation to repository " + repo.name);
        }
      }
    });

  const complete = coverage.members && coverage.outsideCollaborators && (!repos || coverage.repositories);
  const results = leavers.map((employee) => {
    const login = mapping[employee.id];
    const base = { employeeId: employee.id };
    if (!login)
      return { ...base, decision: "UNKNOWN", reason: "No reviewed GitHub login mapping" };
    const paths = access.get(login.toLowerCase()) ?? [];
    if (paths.length) return { ...base, account: login, decision: "ACCESS_RETAINED", paths };
    if (!complete)
      return { ...base, account: login, decision: "UNKNOWN", reason: "GitHub membership could not be read completely" };
    return { ...base, account: login, decision: "NO_ACCESS" };
  });
  return {
    format,
    system: "github",
    source: "github:" + org,
    hrObserved: scope.hrObserved,
    observedAt,
    coverage,
    errors,
    summary: summarize(results),
    results,
  };
}
