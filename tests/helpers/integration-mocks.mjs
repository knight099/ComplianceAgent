// Simulated Splunk HEC, Microsoft Entra token endpoint + Azure Monitor Logs Ingestion API,
// ServiceNow Table API and Jira REST API (v2 and v3), on one loopback HTTP server.
import { createServer } from "node:http";

export async function startMocks() {
  const state = {
    splunk: [],
    sentinel: [],
    tokens: 0,
    snow: new Map(),
    snowNumber: 1000,
    jira: new Map(),
    jiraNumber: 0,
    requests: [],
    fail: {}, // path prefix -> status to return once per request while set
  };
  const json = (res, status, body) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(body === undefined ? "" : JSON.stringify(body));
  };
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url, "http://x");
    const auth = req.headers.authorization ?? "";
    state.requests.push({ method: req.method, path: url.pathname, auth });
    for (const [prefix, status] of Object.entries(state.fail))
      if (url.pathname.startsWith(prefix)) return json(res, status, { error: "simulated outage" });

    // Splunk HTTP Event Collector
    if (url.pathname === "/services/collector/event") {
      if (auth !== "Splunk hec-token") return json(res, 403, { text: "Invalid token", code: 4 });
      for (const line of raw.split("\n").filter(Boolean)) state.splunk.push(JSON.parse(line));
      return json(res, 200, { text: "Success", code: 0 });
    }
    // Entra token endpoint
    const tok = url.pathname.match(/^\/([^/]+)\/oauth2\/v2\.0\/token$/);
    if (tok) {
      const form = new URLSearchParams(raw);
      if (form.get("client_secret") !== "entra-secret" || form.get("scope") !== "https://monitor.azure.com/.default")
        return json(res, 401, { error: "invalid_client" });
      state.tokens++;
      return json(res, 200, { access_token: "monitor-token", expires_in: 3599, token_type: "Bearer" });
    }
    // Logs Ingestion API
    if (/^\/dataCollectionRules\/dcr-[0-9a-f]{32}\/streams\/Custom-ComplyOS_CL$/.test(url.pathname)) {
      if (auth !== "Bearer monitor-token") return json(res, 401, { error: "unauthorized" });
      if (url.searchParams.get("api-version") !== "2023-01-01") return json(res, 400, {});
      state.sentinel.push(...JSON.parse(raw));
      res.writeHead(204).end();
      return;
    }
    // ServiceNow Table API
    const sn = url.pathname.match(/^\/api\/now\/table\/incident(?:\/([^/]+))?$/);
    if (sn) {
      if (auth !== "Basic " + Buffer.from("complyos:snow-pass").toString("base64")) return json(res, 401, { error: { message: "User Not Authenticated" } });
      if (req.method === "GET") {
        const query = url.searchParams.get("sysparm_query") ?? "";
        const want = query.startsWith("correlation_id=") ? query.slice(15) : null;
        const found = [...state.snow.values()].filter((r) => !want || r.correlation_id === want);
        return json(res, 200, { result: found.slice(0, Number(url.searchParams.get("sysparm_limit") ?? 10)) });
      }
      if (req.method === "POST") {
        const body = JSON.parse(raw);
        const rec = { ...body, sys_id: "sys" + state.snowNumber, number: "INC" + state.snowNumber++, state: "1", work_notes_log: [] };
        state.snow.set(rec.sys_id, rec);
        return json(res, 201, { result: rec });
      }
      if (req.method === "PATCH") {
        const rec = state.snow.get(sn[1]);
        if (!rec) return json(res, 404, {});
        const body = JSON.parse(raw);
        if (body.work_notes) rec.work_notes_log.push(body.work_notes);
        Object.assign(rec, { ...body, work_notes: undefined });
        return json(res, 200, { result: rec });
      }
    }
    // Jira REST API
    const jm = url.pathname.match(/^\/rest\/api\/(2|3)\/(.*)$/);
    if (jm) {
      const [, version, rest] = jm;
      if (auth !== "Basic " + Buffer.from("bot@example.com:jira-token").toString("base64") && auth !== "Bearer jira-pat")
        return json(res, 401, { errorMessages: ["Unauthorized"] });
      if (rest === "myself") return json(res, 200, { accountId: "bot" });
      if (rest === "project/SEC") return json(res, 200, { key: "SEC" });
      if ((rest === "search/jql" && version === "3") || (rest === "search" && version === "2")) {
        const { jql } = JSON.parse(raw);
        const label = jql.match(/labels = "([^"]+)"/)?.[1];
        const issues = [...state.jira.values()].filter((i) => i.fields.labels.includes(label)).map((i) => ({ key: i.key, fields: { status: i.fields.status } }));
        return json(res, 200, { issues: issues.slice(0, 1) });
      }
      if (rest === "issue" && req.method === "POST") {
        const { fields } = JSON.parse(raw);
        if (version === "3" && fields.description?.type !== "doc") return json(res, 400, { errors: { description: "Operation value must be an Atlassian Document" } });
        const key = "SEC-" + ++state.jiraNumber;
        state.jira.set(key, { key, version, fields: { ...fields, status: { name: "To Do", statusCategory: { key: "new" } } }, comments: [] });
        return json(res, 201, { id: String(state.jiraNumber), key });
      }
      const im = rest.match(/^issue\/([A-Z]+-\d+)(\/comment|\/transitions)?$/);
      if (im) {
        const issue = state.jira.get(im[1]);
        if (!issue) return json(res, 404, {});
        if (!im[2]) return json(res, 200, { key: issue.key, fields: { status: issue.fields.status } });
        if (im[2] === "/comment") {
          const { body } = JSON.parse(raw);
          issue.comments.push(typeof body === "string" ? body : body.content.map((p) => p.content?.[0]?.text ?? "").join("\n"));
          return json(res, 201, { id: "c" + issue.comments.length });
        }
        if (req.method === "GET")
          return json(res, 200, { transitions: [
            { id: "11", name: "Start", to: { name: "In Progress", statusCategory: { key: "indeterminate" } } },
            { id: "31", name: "Close", to: { name: "Done", statusCategory: { key: "done" } } },
          ] });
        const { transition } = JSON.parse(raw);
        if (transition.id === "31") issue.fields.status = { name: "Done", statusCategory: { key: "done" } };
        res.writeHead(204).end();
        return;
      }
    }
    json(res, 404, { error: "not found " + url.pathname });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, state, close: () => new Promise((r) => server.close(r)) };
}

// Secrets as the integrations file loader expects them (file name -> content).
export const mockSecrets = {
  "/secrets/hec": "hec-token\n",
  "/secrets/entra": "entra-secret",
  "/secrets/snow": "snow-pass",
  "/secrets/jira": "jira-token",
  "/secrets/jira-pat": "jira-pat",
};

export function mockConfig(base) {
  return {
    integrations: [
      { id: "splunk", type: "splunk", url: base, tokenFile: "/secrets/hec", index: "compliance" },
      { id: "sentinel", type: "sentinel", tenantId: "contoso.onmicrosoft.com", clientId: "app-id", clientSecretFile: "/secrets/entra",
        endpoint: base, authority: base, ruleId: "dcr-" + "0123456789abcdef".repeat(2), stream: "Custom-ComplyOS_CL" },
      { id: "servicenow", type: "servicenow", url: base, username: "complyos", passwordFile: "/secrets/snow", assignmentGroup: "Security" },
      { id: "jira", type: "jira", url: base, api: 3, email: "bot@example.com", tokenFile: "/secrets/jira", project: "SEC" },
    ],
  };
}
