// Native integrations: Splunk and Microsoft Sentinel receive the event stream (evidence vault
// entries and collection alerts); ServiceNow and Jira get a ticket per open alert and per access
// removal, updated as the removal moves and closed when it is verified, rejected or expired.
// Configuration comes from a JSON file; secrets are read from files and never stored inline.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

export const siemKinds = ["splunk", "sentinel"];
export const ticketKinds = ["servicenow", "jira"];
const secretKeys = ["token", "password", "secret", "clientSecret", "apiKey", "apiToken"];

export class IntegrationError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function checkUrl(value, what) {
  let u;
  try {
    u = new URL(value);
  } catch {
    throw Error(`${what} is not a valid URL`);
  }
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  if (u.username || u.password || u.hash || u.search || !(u.protocol === "https:" || (local && u.protocol === "http:")))
    throw Error(`${what} must be an https:// URL without credentials or query`);
  return u.href.replace(/\/+$/, "");
}

function secret(file, what, read) {
  if (typeof file !== "string" || !file) throw Error(`${what} file is required`);
  const value = read(file).toString().trim();
  if (!value) throw Error(`${what} file ${file} is empty`);
  return value;
}

// Validates one integration and resolves its secrets. Throws with a message naming the problem.
export function validateIntegration(raw, read = readFileSync) {
  if (!raw || typeof raw !== "object") throw Error("Integration must be an object");
  const id = raw.id ?? raw.type;
  const where = `Integration ${id ?? "?"}`;
  const fail = (m) => {
    throw Error(`${where}: ${m}`);
  };
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(id ?? "")) fail("id must be lowercase letters, digits and dashes");
  if (![...siemKinds, ...ticketKinds].includes(raw.type)) fail("type must be splunk, sentinel, servicenow or jira");
  for (const k of secretKeys) if (k in raw) fail(`put the ${k} in a file and use ${k}File`);
  const wrap = (fn) => {
    try {
      return fn();
    } catch (e) {
      fail(e.message);
    }
  };
  const c = { id, type: raw.type, enabled: raw.enabled !== false };
  if (raw.organizations !== undefined) {
    if (!Array.isArray(raw.organizations) || !raw.organizations.length || !raw.organizations.every((o) => typeof o === "string" && o))
      fail("organizations must list organization IDs");
    c.organizations = raw.organizations;
  }
  if (siemKinds.includes(raw.type)) c.history = raw.history !== false;
  if (ticketKinds.includes(raw.type)) {
    c.subjects = raw.subjects ?? ["collection_alert", "access_removal"];
    if (!Array.isArray(c.subjects) || !c.subjects.length || !c.subjects.every((s) => ["collection_alert", "access_removal"].includes(s)))
      fail("subjects must list collection_alert and/or access_removal");
    c.identifiers = raw.identifiers !== false;
    if (raw.extraFields !== undefined && (typeof raw.extraFields !== "object" || Array.isArray(raw.extraFields))) fail("extraFields must be an object");
    c.extraFields = raw.extraFields ?? {};
  }
  switch (raw.type) {
    case "splunk":
      c.url = wrap(() => checkUrl(raw.url, "url"));
      c.token = wrap(() => secret(raw.tokenFile, "HEC token", read));
      c.index = raw.index;
      c.sourcetype = raw.sourcetype ?? "complyos:event";
      break;
    case "sentinel":
      for (const k of ["tenantId", "clientId", "ruleId", "stream"]) if (typeof raw[k] !== "string" || !raw[k]) fail(`${k} is required`);
      if (!/^[A-Za-z0-9.-]+$/.test(raw.tenantId)) fail("tenantId is invalid");
      if (!/^dcr-[0-9a-f]{32}$/.test(raw.ruleId)) fail("ruleId must be the data collection rule's immutable ID (dcr-…)");
      if (!/^Custom-[A-Za-z0-9_]+$/.test(raw.stream)) fail("stream must look like Custom-ComplyOS_CL");
      Object.assign(c, { tenantId: raw.tenantId, clientId: raw.clientId, ruleId: raw.ruleId, stream: raw.stream });
      c.endpoint = wrap(() => checkUrl(raw.endpoint, "endpoint"));
      c.authority = wrap(() => checkUrl(raw.authority ?? "https://login.microsoftonline.com", "authority"));
      c.clientSecret = wrap(() => secret(raw.clientSecretFile, "client secret", read));
      break;
    case "servicenow":
      c.url = wrap(() => checkUrl(raw.url, "url"));
      c.table = raw.table ?? "incident";
      if (!/^[a-z0-9_]{1,80}$/.test(c.table)) fail("table is invalid");
      if (raw.username) {
        c.username = raw.username;
        c.password = wrap(() => secret(raw.passwordFile, "password", read));
      } else c.bearer = wrap(() => secret(raw.tokenFile, "OAuth token (or set username and passwordFile)", read));
      c.assignmentGroup = raw.assignmentGroup;
      c.resolveFields = raw.resolveFields ?? { state: "6", close_code: "Solution provided" };
      break;
    case "jira":
      c.url = wrap(() => checkUrl(raw.url, "url"));
      if (!/^[A-Z][A-Z0-9_]{0,30}$/.test(raw.project ?? "")) fail("project must be a Jira project key");
      c.project = raw.project;
      c.issueType = raw.issueType ?? "Task";
      c.api = raw.api ?? (new URL(c.url).hostname.endsWith(".atlassian.net") ? 3 : 2);
      if (![2, 3].includes(c.api)) fail("api must be 2 or 3");
      if (raw.email) {
        c.email = raw.email;
        c.token = wrap(() => secret(raw.tokenFile, "API token", read));
      } else c.bearer = wrap(() => secret(raw.tokenFile, "personal access token", read));
      c.doneTransition = raw.doneTransition;
      c.labels = raw.labels ?? [];
      if (!Array.isArray(c.labels) || !c.labels.every((l) => /^[^\s]{1,100}$/.test(l))) fail("labels must be words without spaces");
      break;
  }
  return c;
}

export function loadIntegrations(file = process.env.INTEGRATIONS_FILE, read = readFileSync) {
  if (!file) return [];
  let doc;
  try {
    doc = JSON.parse(read(file).toString());
  } catch (e) {
    throw Error(`Cannot read integrations file ${file}: ${e.message}`);
  }
  const list = Array.isArray(doc) ? doc : doc.integrations;
  if (!Array.isArray(list)) throw Error("Integrations file must contain an \"integrations\" list");
  const out = list.map((r) => validateIntegration(r, read)).filter((c) => c.enabled);
  const ids = new Set();
  for (const c of out) {
    if (ids.has(c.id)) throw Error(`Integration id ${c.id} is used twice`);
    ids.add(c.id);
  }
  return out;
}

// ---- HTTP -------------------------------------------------------------------------------------

async function call(fetchImpl, url, { method = "GET", headers = {}, body, json = true } = {}) {
  let res;
  try {
    res = await fetchImpl(url, {
      method,
      headers: { Accept: "application/json", ...(body !== undefined && json ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body === undefined ? undefined : json ? JSON.stringify(body) : body,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    throw new IntegrationError(`${method} ${new URL(url).host} failed: ${e.cause?.code ?? e.name}`);
  }
  const text = await res.text();
  if (!res.ok) {
    // Error bodies are kept short and stripped of anything that looks like a token.
    const snippet = text.replace(/[A-Za-z0-9+/=_-]{32,}/g, "…").replace(/\s+/g, " ").slice(0, 160);
    throw new IntegrationError(`${method} ${new URL(url).pathname} returned HTTP ${res.status}${snippet ? ": " + snippet : ""}`, res.status);
  }
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// ---- SIEM -------------------------------------------------------------------------------------

export function siemClient(c, fetchImpl = fetch) {
  if (c.type === "splunk") {
    return {
      async send(events) {
        const body = events
          .map((e) =>
            JSON.stringify({
              time: Date.parse(e.time) / 1000,
              source: "complyos",
              sourcetype: c.sourcetype,
              ...(c.index ? { index: c.index } : {}),
              event: e,
            }),
          )
          .join("\n");
        await call(fetchImpl, c.url + "/services/collector/event", {
          method: "POST",
          headers: { Authorization: "Splunk " + c.token, "Content-Type": "application/json" },
          body,
          json: false,
        });
      },
    };
  }
  let token = null;
  let expires = 0;
  async function bearer() {
    if (token && Date.now() < expires) return token;
    const form = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: c.clientId,
      client_secret: c.clientSecret,
      scope: "https://monitor.azure.com/.default",
    });
    const r = await call(fetchImpl, `${c.authority}/${c.tenantId}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      json: false,
    });
    if (!r?.access_token) throw new IntegrationError("Microsoft Entra did not return an access token");
    token = r.access_token;
    expires = Date.now() + Math.max(60, (Number(r.expires_in) || 3600) - 300) * 1000;
    return token;
  }
  return {
    async send(events) {
      const rows = events.map((e) => ({
        TimeGenerated: e.time,
        EventId: e.id,
        Category: e.category,
        Action: e.action,
        Severity: e.severity,
        Organization: e.organization,
        Actor: e.actor ?? "",
        Subject: e.subject ?? "",
        Details: e.details ?? {},
        VaultSeq: e.vault?.seq ?? null,
        EntryHash: e.vault?.entryHash ?? "",
      }));
      await call(fetchImpl, `${c.endpoint}/dataCollectionRules/${c.ruleId}/streams/${c.stream}?api-version=2023-01-01`, {
        method: "POST",
        headers: { Authorization: "Bearer " + (await bearer()) },
        body: rows,
      });
    },
  };
}

// ---- Ticketing --------------------------------------------------------------------------------

export const correlationKey = (organization, kind, id) =>
  "complyos-" + createHash("sha256").update(`${organization}\u0000${kind}\u0000${id}`).digest("hex").slice(0, 24);

const adf = (text) => ({
  type: "doc",
  version: 1,
  content: text.split("\n").map((line) => (line ? { type: "paragraph", content: [{ type: "text", text: line }] } : { type: "paragraph" })),
});

export function ticketClient(c, fetchImpl = fetch) {
  if (c.type === "servicenow") {
    const auth = c.username ? "Basic " + Buffer.from(`${c.username}:${c.password}`).toString("base64") : "Bearer " + c.bearer;
    const base = `${c.url}/api/now/table/${c.table}`;
    const h = { Authorization: auth };
    const link = (id) => `${c.url}/nav_to.do?uri=${encodeURIComponent(`${c.table}.do?sys_id=${id}`)}`;
    return {
      async check() {
        await call(fetchImpl, `${base}?sysparm_limit=1&sysparm_fields=sys_id`, { headers: h });
      },
      async find(key) {
        const q = new URLSearchParams({ sysparm_query: `correlation_id=${key}`, sysparm_fields: "sys_id,number", sysparm_limit: "1" });
        const r = await call(fetchImpl, `${base}?${q}`, { headers: h });
        const t = r?.result?.[0];
        return t ? { ref: t.sys_id, number: t.number, url: link(t.sys_id) } : null;
      },
      async create(key, { summary, description, severity }) {
        const urgency = severity === "high" ? "2" : "3";
        const r = await call(fetchImpl, base, {
          method: "POST",
          headers: h,
          body: {
            short_description: summary.slice(0, 160),
            description,
            correlation_id: key,
            correlation_display: "ComplyOS",
            urgency,
            impact: urgency,
            ...(c.assignmentGroup ? { assignment_group: c.assignmentGroup } : {}),
            ...c.extraFields,
          },
        });
        const t = r?.result;
        if (!t?.sys_id) throw new IntegrationError("ServiceNow did not return the new record");
        return { ref: t.sys_id, number: t.number ?? t.sys_id, url: link(t.sys_id) };
      },
      async comment(ref, text) {
        await call(fetchImpl, `${base}/${encodeURIComponent(ref)}`, { method: "PATCH", headers: h, body: { work_notes: text } });
      },
      async close(ref, text) {
        await call(fetchImpl, `${base}/${encodeURIComponent(ref)}`, {
          method: "PATCH",
          headers: h,
          body: { ...c.resolveFields, close_notes: text, work_notes: text },
        });
      },
    };
  }
  const auth = c.email ? "Basic " + Buffer.from(`${c.email}:${c.token}`).toString("base64") : "Bearer " + c.bearer;
  const api = `${c.url}/rest/api/${c.api}`;
  const h = { Authorization: auth };
  const text = (t) => (c.api === 3 ? adf(t) : t);
  return {
    async check() {
      await call(fetchImpl, `${api}/myself`, { headers: h });
      await call(fetchImpl, `${api}/project/${c.project}`, { headers: h });
    },
    async find(key) {
      const body = { jql: `project = "${c.project}" AND labels = "${key}"`, fields: ["status"], maxResults: 1 };
      const r = await call(fetchImpl, c.api === 3 ? `${api}/search/jql` : `${api}/search`, { method: "POST", headers: h, body });
      const t = r?.issues?.[0];
      return t ? { ref: t.key, number: t.key, url: `${c.url}/browse/${t.key}` } : null;
    },
    async create(key, { summary, description }) {
      const r = await call(fetchImpl, `${api}/issue`, {
        method: "POST",
        headers: h,
        body: {
          fields: {
            project: { key: c.project },
            issuetype: { name: c.issueType },
            summary: summary.slice(0, 250),
            description: text(description),
            labels: ["complyos", key, ...c.labels],
            ...c.extraFields,
          },
        },
      });
      if (!r?.key) throw new IntegrationError("Jira did not return the new issue");
      return { ref: r.key, number: r.key, url: `${c.url}/browse/${r.key}` };
    },
    async comment(ref, t) {
      await call(fetchImpl, `${api}/issue/${encodeURIComponent(ref)}/comment`, { method: "POST", headers: h, body: { body: text(t) } });
    },
    async close(ref, t) {
      await this.comment(ref, t);
      const issue = await call(fetchImpl, `${api}/issue/${encodeURIComponent(ref)}?fields=status`, { headers: h });
      if (issue?.fields?.status?.statusCategory?.key === "done") return;
      const { transitions = [] } = (await call(fetchImpl, `${api}/issue/${encodeURIComponent(ref)}/transitions`, { headers: h })) ?? {};
      const want = c.doneTransition?.toLowerCase();
      const pick = want
        ? transitions.find((x) => x.name?.toLowerCase() === want || x.to?.name?.toLowerCase() === want)
        : transitions.find((x) => x.to?.statusCategory?.key === "done");
      if (!pick) throw new IntegrationError(`No transition to ${c.doneTransition ?? "a Done status"} is available for ${ref}`);
      await call(fetchImpl, `${api}/issue/${encodeURIComponent(ref)}/transitions`, { method: "POST", headers: h, body: { transition: { id: pick.id } } });
    },
  };
}
