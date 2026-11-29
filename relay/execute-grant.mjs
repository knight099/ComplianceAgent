import pg from "pg";
import { executeGrant } from "../lib/execute-grant.mjs";

const { CONTROL_URL, EXECUTOR_TOKEN, EXECUTOR_SOURCE, EXECUTOR_DATABASE_URL }=process.env;
if (!EXECUTOR_SOURCE || !EXECUTOR_TOKEN || !EXECUTOR_DATABASE_URL) throw Error("Configure the executor source, token and target database");
const origin=new URL(CONTROL_URL);
if (!(origin.protocol==="https:" || (origin.protocol==="http:" && ["localhost","127.0.0.1","[::1]"].includes(origin.hostname))) ||
    origin.username || origin.password || origin.search || origin.hash || origin.pathname!=="/") throw Error("Invalid control-plane origin");
async function request(params) {
  const url=new URL("/api/v1/grant-executions",origin);
  url.search=new URLSearchParams(params);
  const response=await fetch(url,{method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),
    headers:{Authorization:"Bearer "+EXECUTOR_TOKEN}});
  if (!response.ok) throw Error("Execution queue returned HTTP "+response.status);
  return response.json();
}
const job=await request({action:"claim"});
if (job) {
  if (job.source!==EXECUTOR_SOURCE) throw Error("Wrong executor source");
  const client=new pg.Client({connectionString:EXECUTOR_DATABASE_URL,connectionTimeoutMillis:5000});
  await client.connect();
  try {
    const outcome=await executeGrant(client,job,async () => (await request({action:"preflight",lease:job.lease})).authorized===true);
    await request({action:"finish",lease:job.lease,outcome});
    console.log(job.proposal_id,outcome);
  } finally { await client.end(); }
}
