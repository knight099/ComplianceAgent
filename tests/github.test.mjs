import test from "node:test";
import assert from "node:assert/strict";
import { auditGithubLeavers, validateMapping } from "../connectors/github/index.mjs";
import { validateLeaverReport } from "../lib/leaver-access-contract.mjs";

const scope = {
  hrObserved: "2026-11-30T00:00:00Z",
  employees: [
    { id: "E1", status: "terminated" },
    { id: "E2", status: "terminated" },
    { id: "E3", status: "terminated" },
    { id: "E4", status: "active" },
  ],
};
const mapping = { E1: "Jordan-Lee", E2: "sam-old", E4: "alex" };

function fake(pages, fail = {}) {
  const calls = [];
  const send = async (url, init) => {
    calls.push(url.pathname + url.search);
    assert.equal(init.headers.Authorization, "Bearer t");
    const key = url.pathname;
    if (fail[key]) return new Response("{}", { status: fail[key] });
    const list = pages[key] ?? [[]];
    const page = Number(url.searchParams.get("page") ?? 1);
    const headers = page < list.length
      ? { link: `<https://api.github.com${key}?per_page=100&page=${page + 1}>; rel="next"` }
      : {};
    return Response.json(list[page - 1], { headers });
  };
  return { send, calls };
}

const pages = {
  "/orgs/acme/members": [[{ login: "alex" }], [{ login: "jordan-lee" }]],
  "/orgs/acme/outside_collaborators": [[]],
  "/orgs/acme/invitations": [[]],
  "/orgs/acme/teams": [[{ slug: "finance", name: "Finance" }]],
  "/orgs/acme/teams/finance/members": [[{ login: "jordan-lee" }, { login: "alex" }]],
};

test("flags a leaver who is still a member, across pages and teams", async () => {
  const { send } = fake(pages);
  const report = await auditGithubLeavers(scope, { org: "acme", token: "t", mapping }, send);
  const byId = Object.fromEntries(report.results.map((r) => [r.employeeId, r]));
  assert.equal(byId.E1.decision, "ACCESS_RETAINED");
  assert.deepEqual(byId.E1.paths, ["Organization member", "Team Finance"]);
  assert.equal(byId.E2.decision, "NO_ACCESS");
  assert.equal(byId.E3.decision, "UNKNOWN", "no mapping is never treated as no access");
  assert.equal(byId.E4, undefined, "active employees are not reported");
  assert.deepEqual(report.summary, { leavers: 3, retained: 1, unknown: 1, noAccess: 1 });
  validateLeaverReport(report);
});

test("a failed membership read makes clean results UNKNOWN", async () => {
  const { send } = fake(pages, { "/orgs/acme/outside_collaborators": 403 });
  const report = await auditGithubLeavers(scope, { org: "acme", token: "t", mapping }, send);
  const byId = Object.fromEntries(report.results.map((r) => [r.employeeId, r]));
  assert.equal(byId.E1.decision, "ACCESS_RETAINED", "positive evidence still counts");
  assert.equal(byId.E2.decision, "UNKNOWN");
  assert.equal(report.coverage.outsideCollaborators, false);
  assert.match(report.errors[0], /HTTP 403/);
});

test("rejects continuation links to other hosts and bad mappings", async () => {
  const send = async () =>
    Response.json([], { headers: { link: '<https://evil.example/orgs/acme/members?page=2>; rel="next"' } });
  const report = await auditGithubLeavers(scope, { org: "acme", token: "t", mapping }, send);
  assert.equal(report.coverage.members, false);
  assert.throws(() => validateMapping({ A: "same", B: "SAME" }), /two employees/);
  assert.throws(() => validateMapping({ A: "bad login!" }), /Invalid/);
});

test("repository-level access and invitations are reported when --repos is used", async () => {
  const repoPages = {
    ...pages,
    "/orgs/acme/repos": [[{ name: "payroll" }, { name: "site" }]],
    "/repos/acme/payroll/collaborators": [[{ login: "sam-old", role_name: "admin" }]],
    "/repos/acme/payroll/invitations": [[]],
    "/repos/acme/site/collaborators": [[]],
    "/repos/acme/site/invitations": [[{ invitee: { login: "jordan-lee" } }]],
  };
  const { send } = fake(repoPages);
  const report = await auditGithubLeavers(scope, { org: "acme", token: "t", mapping, repos: true }, send);
  const by = Object.fromEntries(report.results.map((r) => [r.employeeId, r]));
  assert.deepEqual(by.E2.paths, ["Direct admin on repository payroll"]);
  assert.ok(by.E1.paths.includes("Pending invitation to repository site"));
  assert.equal(report.coverage.repositories, true);
  const broken = fake(repoPages, { "/repos/acme/site/collaborators": 403 });
  const partial = await auditGithubLeavers(scope, { org: "acme", token: "t", mapping, repos: true }, broken.send);
  assert.equal(Object.fromEntries(partial.results.map((r) => [r.employeeId, r])).E2.decision, "ACCESS_RETAINED", "evidence found before the failure still counts");
  assert.equal(partial.coverage.repositories, false);
});
