import { activeBundleRevision, evaluateAccessReview, loadBundlePolicy, secureOrigin } from "../lib/opa-access-review.mjs";
import { collectSaviynt, attachGovernance } from "../connectors/saviynt/index.mjs";
import pg from "pg";
import { readFile } from "node:fs/promises";
import { readHrInput } from "../connectors/hr/input.mjs";
import { collectDirectoryMatches } from "../connectors/entra/index.mjs";
import { buildAccessReport } from "../lib/access-report.mjs";
import { resolveEnvSecrets } from "../lib/secrets.mjs";
// Settings may hold references to the customer's secret store (aws-sm:, azure-kv:, vault:, local: …); read them here, on the relay.
await resolveEnvSecrets(["SOURCE_DATABASE_URL", "RELAY_TOKEN", "ENTRA_ACCESS_TOKEN", "SAVIYNT_TOKEN"]);

const args = process.argv.slice(2);
const verifyNext = args[0] === "--verify-next";
if (verifyNext) args.shift();
const useEntra = args.at(-1) === "--entra";
if (useEntra) args.pop();
const [policyFile, input, scopePath] = args;
if (!input || args.length > 3 || !process.env.SOURCE_DATABASE_URL)
  throw Error("Set SOURCE_DATABASE_URL and supply policy.json, HR input, optional CSV scope and optional --entra");
const managed = policyFile === "--signed-policy";
const registryRevision = () => activeBundleRevision(process.env.CONTROL_URL, process.env.POLICY_ID, process.env.RELAY_TOKEN);
const revision = managed ? await registryRevision() : null;
const policy = managed ? await loadBundlePolicy(process.env.OPA_ORIGIN, revision) : JSON.parse(await readFile(policyFile, "utf8"));
async function controlRequest(path, body) {
  const token = process.env.RELAY_TOKEN;
  if (!token) throw Error("Configure a source-bound read-only RELAY_TOKEN");
  const response = await fetch(new URL(path,secureOrigin(process.env.CONTROL_URL)),{
    method:"POST", redirect:"error", signal:AbortSignal.timeout(30000),
    headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"}, body
  });
  if (!response.ok) throw Error("Verification collection request failed: HTTP "+response.status);
  return response.json();
}
let request;
if (verifyNext) {
  request = await controlRequest("/api/v1/verification-requests?"+new URLSearchParams({policy:policy.id}));
  if (!request) process.exit(0);
  if (request.source !== policy.source) throw Error("Verification request outside configured policy source");
}
const feed = await readHrInput(input, scopePath);
if (useEntra && !process.env.ENTRA_ACCESS_TOKEN) throw Error("Configure ENTRA_ACCESS_TOKEN");
const directory = useEntra
  ? await collectDirectoryMatches(feed.employees, process.env.ENTRA_ACCESS_TOKEN)
  : undefined;
const governance = process.env.SAVIYNT_CONFIG
  ? await collectSaviynt(JSON.parse(await readFile(process.env.SAVIYNT_CONFIG, "utf8")), feed.source, process.env.SAVIYNT_TOKEN)
  : null;
const client = new pg.Client({
  connectionString: process.env.SOURCE_DATABASE_URL, connectionTimeoutMillis: 5000,
  statement_timeout: 10000, options: "-c default_transaction_read_only=on",
});
await client.connect();
try {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const report = await buildAccessReport(feed, policy, (sql, args) => client.query(sql, args), new Date(), directory);
  const commit = await client.query("COMMIT");
  if (commit.command !== "COMMIT") throw Error("Catalog snapshot failed. Retry collection");
  if (governance) attachGovernance(report, governance);
  const evaluated = process.env.OPA_ORIGIN ? await evaluateAccessReview(report, process.env.OPA_ORIGIN) : report;
  if (managed && await registryRevision() !== revision) throw Error("Policy changed during collection. Retry the review");
  if (verifyNext) {
    if (Date.parse(evaluated.observedAt)<=Date.parse(request.finished_at))
      throw Error("Collection must postdate execution. Check relay clock");
    const covered = evaluated.rows.some(row => row.employeeId===request.employee && row.databaseRole===request.account &&
      JSON.stringify(row.resource)===JSON.stringify(request.resource));
    if (!covered) throw Error("Verification target is outside the configured collection scope");
    const receipt = await controlRequest("/api/v1/access-reviews",JSON.stringify(evaluated));
    console.log("Uploaded verification review",receipt.id,"for proposal",request.proposal_id);
  } else {
    console.log(JSON.stringify(evaluated, null, 2));
  }
} finally {
  await client.end();
}
