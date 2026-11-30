import { POST as requestVerification } from "../../app/api/v1/verification-requests/route.js";
import { executeGrant } from "../../lib/execute-grant.mjs";
import { POST as executorAction } from "../../app/api/v1/grant-executions/route.js";
import { GET as proposalQueue, POST as proposalAction } from "../../app/api/v1/grant-proposals/route.js";
import { GET as incidents, POST as recordActivity } from "../../app/api/v1/access-incidents/route.js";
import { GET as bundle } from "../../app/api/v1/policy-bundles/route.js";
import { bundleRevision } from "../../lib/policy-bundle.mjs";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GET as registry, POST as approve } from "../../app/api/v1/policy-registry/route.js";
import { GET as getReviews, POST as postReview } from "../../app/api/v1/access-reviews/route.js";
import { buildAccessReport } from "../../lib/access-report.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { database, saveEvidence, evidenceById, organizationTransaction } from "../../lib/store.mjs";
import { issue, revoke } from "../../lib/identities.mjs";
import { GET as health } from "../../app/api/collection-health/route.js";
import { GET as alerts } from "../../app/api/collection-alerts/route.js";
import { GET as assessments } from "../../app/api/v1/assessments/route.js";
import { POST as upload } from "../../app/api/assessments/route.js";
const run = promisify(execFile);

test("dedicated logins run operations and monitoring without access to migrations or each other's roles", async t => {
  const adminUrl = process.env.COMPLYOS_TEST_DATABASE_URL;
  assert.ok(adminUrl, "Provide COMPLYOS_TEST_DATABASE_URL for a disposable database");
  const passwords = [randomBytes(32).toString("hex"), randomBytes(32).toString("hex")];
  const env = { ...process.env, DATABASE_URL: adminUrl, APP_DB_PASSWORD: passwords[0], WORKER_DB_PASSWORD: passwords[1] };
  for (let i = 0; i < 2; i++)
    await run(process.execPath, ["scripts/migrate.mjs", "--provision-runtime"], {env});
  const admin = new pg.Pool({connectionString: adminUrl});
  t.after(() => admin.end());
  const org = "runtime-test";
  await admin.query("INSERT INTO organizations VALUES ($1)", [org]);
  const secret = await issue(admin, "operator", "runtime-reviewer", null, "reviewer", org);
  const relaySecret = await issue(admin, "relay", "runtime-relay", "runtime-source", undefined, org);
  await admin.query("GRANT SELECT (kind,name,source,secret_hash,ai_enabled,revoked_at,organization_id) ON access_identities TO complyos_app");
  await run(process.execPath, ["scripts/migrate.mjs"], {env}); // schema-only upgrade of legacy grants
  await issue(admin, "relay", "runtime-other-relay", "other-source");
  const urls = ["complyos_app", "complyos_worker"].map((name,i) => {
    const url = new URL(adminUrl);
    url.username = name;
    url.password = passwords[i];
    return url.href;
  });
  process.env.AUTH_MODE = "named";
  process.env.DATABASE_URL = urls[0];
  const app = database();
  t.after(() => app.end());
  const worker = new pg.Pool({connectionString:urls[1]});
  t.after(() => worker.end());
  for (const [pool, name, forbiddenRole] of [[app,"complyos_app","complyos_monitor"], [worker,"complyos_worker","complyos_assessment"]]) {
    assert.equal((await pool.query("SELECT current_user AS name")).rows[0].name, name);
    for (const sql of ["ALTER TABLE assessments ADD COLUMN denied int", "CREATE ROLE denied",
      "INSERT INTO organizations VALUES ('denied')", "SELECT * FROM assessments", "SELECT secret_hash FROM access_identities", "SELECT name FROM access_identities", "SET ROLE " + forbiddenRole])
      await assert.rejects(pool.query(sql), {code:"42501"});
  }
  await assert.rejects(worker.query("SELECT * FROM public.authenticate_identity($1,$2,$3)", ["relay","x",null]), {code:"42501"});
  await organizationTransaction("alertReader", org, async client => {
    assert.deepEqual((await client.query("SELECT kind,source FROM access_identities")).rows,
      [{kind:"relay",source:"runtime-source"}]);
  });
  const req = new Request("http://localhost", {headers:{
    authorization:"Basic " + Buffer.from("runtime-reviewer:" + secret).toString("base64"),
  }});
  assert.deepEqual(await (await assessments(req)).json(), []);
  const endpoint = "http://localhost/api/v1/access-reviews";
  const list = async (request = req) => (await getReviews(request)).json();
  const at = new Date();
  const scope = { source: "runtime-source", hrObserved: at.toISOString(), hrRevision: "HR-1",
    employees: [{ id: "employee", role: "reader", status: "active", businessRole: "Marketing" }],
    resources: [["public", "kyc"]] };
  const policy = { source: scope.source, id: "customer-data", version: "1", reviewer: "owner", reference: "SOP-4",
    datasets: [{ resource: scope.resources[0], classification: "restricted", roles: { Marketing: "none" } }] };
  const review = (readable, time) => buildAccessReport(scope, policy, async () => ({
    rows: [{ resource_known: true, identity_known: true, readable_as: readable, paths: [], grantees: [] }]
  }), time);
  const submit = report => postReview(new Request(endpoint, { method: "POST",
    headers: { authorization: "Bearer " + relaySecret }, body: JSON.stringify(report) }));
  const first = await review(["reader"], at);
  first.saviynt = { analyticsName: "KYC history", observedAt: at.toISOString(), coverage: "observed" };
  const subject = first.rows[0];
  subject.governance = [{ recordId: "approval-1", employeeId: subject.employeeId, account: subject.databaseRole,
    schema: subject.resource[0], table: subject.resource[1], entitlement: "read KYC", approvedRole: "Lending",
    status: "revoked", expiresAt: null }];
  const firstResponse = await submit(first);
  assert.equal(firstResponse.status, 200);
  const firstId = (await firstResponse.json()).id;
  assert.equal((await (await submit(first)).json()).id, firstId);
  assert.equal((await submit({ ...first, source: "other", rows: [] })).status, 403);
  assert.equal((await submit({ ...first, rows: [{...first.rows[0], outcome: "AS_EXPECTED"}] })).status, 400);
  const second = await review([], new Date(at.getTime() + 1000));
  const secondId = (await (await submit(second)).json()).id;
  assert.deepEqual((await list()).map(run => run.id), [secondId, firstId]);
  const fetchById = (id, headers) => getReviews(new Request(endpoint + "?id=" + id, { headers }));
  for (const [id, outcome] of [[firstId, "EXCESS_ACCESS"], [secondId, "AS_EXPECTED"]])
    assert.equal((await (await fetchById(id, req.headers)).json()).rows[0].outcome, outcome);
  const storedReview = await (await fetchById(firstId, req.headers)).json();
  assert.deepEqual(storedReview.rows[0].governance, subject.governance);
  assert.deepEqual(storedReview.saviynt, first.saviynt);
  const outsider = await issue(admin, "operator", "outside-reviewer", null, "reviewer", "installation");
  const outsideHeaders = { authorization: "Basic " + Buffer.from("outside-reviewer:" + outsider).toString("base64") };
  assert.equal((await fetchById(firstId, outsideHeaders)).status, 404);
  assert.deepEqual(await list(new Request(endpoint, { headers: outsideHeaders })), []);
  await organizationTransaction("assessment", "installation", async client => {
    assert.equal((await client.query("SELECT id FROM access_reviews")).rowCount, 0);
  });
  const registryUrl = "http://localhost/api/v1/policy-registry";
  const publish = (definition, effectiveAt) => approve(new Request(registryUrl, {method:"POST",
    headers:{...Object.fromEntries(req.headers),"content-type":"application/json"}, body:JSON.stringify({definition,effectiveAt})}));
  const replay = id => registry(new Request(registryUrl + "?review=" + id, {headers:req.headers}));
  assert.equal((await publish(policy)).status,403);
  process.env.POLICY_APPROVERS = JSON.stringify({[org]:["runtime-reviewer"]});
  assert.equal((await publish(policy, "2000-01-01T00:00:00Z")).status,400);
  assert.equal((await publish(policy)).status,201);
  assert.equal((await publish(policy)).status,409);
  assert.equal((await (await replay(firstId)).json()).status,"NO_EFFECTIVE_REVISION");
  const bundleDir = await mkdtemp(join(tmpdir(),"registry-bundles-"));
  process.env.POLICY_BUNDLE_DIR = bundleDir;
  t.after(() => rm(bundleDir,{recursive:true,force:true}));
  const fetchBundle = (token, format="archive") => bundle(new Request("http://localhost/api/v1/policy-bundles?policy=customer-data&format="+format,
    {headers:{authorization:"Bearer "+token}}));
  assert.equal((await fetchBundle("invalid")).status,403);
  const otherSource = await issue(admin,"relay","separate-source","unrelated",undefined,org);
  const otherOrg = await issue(admin,"relay","separate-org",scope.source,undefined,"installation");
  for (const token of [otherSource,otherOrg]) assert.equal((await fetchBundle(token)).status,404);
  await revoke(admin,"relay","separate-source",org);
  assert.equal((await fetchBundle(relaySecret)).status,503);
  const digest = bundleRevision(org,policy);
  assert.deepEqual(await (await fetchBundle(relaySecret,"revision")).json(),{revision:digest});
  await writeFile(join(bundleDir,digest+".tar.gz"),"archive fixture");
  assert.equal(await (await fetchBundle(relaySecret)).text(),"archive fixture");
  const historical = await review(["reader"],new Date());
  const historicalId = (await (await submit(historical)).json()).id;
  const replacement = {...policy,version:"2",datasets:[{...policy.datasets[0],roles:{Marketing:"read"}}]};
  assert.equal((await publish(replacement,new Date(Date.now()+86400000).toISOString())).status,201);
  const playback = await (await replay(historicalId)).json();
  assert.equal(playback.effectiveVersion,"1");
  assert.equal(playback.approvedBy,"runtime-reviewer");
  assert.equal(playback.decisions[0].replayed,"EXCESS_ACCESS");
  assert.equal((await (await registry(new Request(registryUrl+"?source=runtime-source&policy=customer-data",{headers:req.headers}))).json()).version,"1");
  const future = await review(["reader"],new Date(Date.now()+86401000));
  const futureId=(await (await submit(future)).json()).id;
  assert.equal((await (await replay(futureId)).json()).status,"FUTURE_COLLECTION");
  const immediate = { ...replacement,version:"3" };
  assert.equal((await publish(immediate)).status,201);
  // The database clock has microseconds, JavaScript milliseconds: step past the publish instant.
  await new Promise(r => setTimeout(r, 5));
  const later = await review(["reader"],new Date());
  const laterId=(await (await submit(later)).json()).id;
  const laterReplay=await (await replay(laterId)).json();
  assert.equal(laterReplay.effectiveVersion,"3");
  assert.equal(laterReplay.decisions[0].expected,"read");
  assert.equal(laterReplay.decisions[0].recorded,"EXCESS_ACCESS");
  assert.equal(laterReplay.decisions[0].replayed,"AS_EXPECTED");
  assert.equal((await (await replay(historicalId)).json()).effectiveVersion,"1");
  assert.deepEqual(await (await registry(new Request(registryUrl,{headers:outsideHeaders}))).json(),[]);
  assert.equal((await registry(new Request(registryUrl+"?review="+historicalId,{headers:outsideHeaders}))).status,404);
  await organizationTransaction("assessment", org, async client => {
    await assert.rejects(client.query("DELETE FROM policy_revisions"), {code:"42501"});
  });
  const start = Date.now() - 30 * 60000;
  const incidentPolicy = {...policy, id:"incident-test"};
  const collect = async (offset, grants) => {
    const time = new Date(start + offset);
    return buildAccessReport({...scope,hrObserved:time.toISOString()}, incidentPolicy, async () => ({
      rows:[{resource_known:true,identity_known:true,readable_as:grants,paths:[],grantees:[]}]
    }), time);
  };
  const save = async report => {
    const response = await submit(report);
    assert.equal(response.status,200);
    return (await response.json()).id;
  };
  const approverSecret=await issue(admin,"operator","remediation-reviewer",null,"reviewer",org);
  const approverHeaders={authorization:"Basic "+Buffer.from("remediation-reviewer:"+approverSecret).toString("base64")};
  const act=(body,headers=req.headers) => {
    const h=new Headers(headers);
    h.set("Content-Type","application/json");
    return proposalAction(new Request(endpoint,{method:"POST",headers:h,body:JSON.stringify(body)}));
  };
  const candidate=await collect(100,["reader"]);
  candidate.policy={...candidate.policy,id:"grant-removal"};
  const target={action:"propose",review:await save(candidate),employee:candidate.rows[0].employeeId,resource:candidate.rows[0].resource};
  assert.equal((await act(target)).status,409);
  candidate.observedAt=new Date(start+200).toISOString();
  const dbFact=candidate.rows[0].evidence.observations.find(o=>o.kind==="postgres.catalog-select");
  dbFact.observedAt=candidate.observedAt;
  candidate.rows[0].evidence.directTableSelect=true;
  await admin.query("CREATE ROLE reader; CREATE TABLE public.kyc (id integer); GRANT SELECT ON public.kyc TO reader");
  const fingerprint=(await admin.query("SELECT current_database() AS database,'public.kyc'::regclass::oid::text AS \"tableOid\",'reader'::regrole::oid::text AS \"roleOid\"")).rows[0];
  candidate.rows[0].evidence.grantTarget=fingerprint;
  target.review=await save(candidate);
  const submitted=await act(target);
  assert.equal(submitted.status,201);
  const {id}=await submitted.json();
  assert.deepEqual(await (await act(target)).json(),{id});
  const approveGrant={action:"approved",id};
  assert.equal((await act(approveGrant,approverHeaders)).status,403);
  process.env.REMEDIATION_APPROVERS=JSON.stringify({[org]:["runtime-reviewer","remediation-reviewer"]});
  assert.equal((await act(approveGrant)).status,403);
  assert.equal((await act(approveGrant,approverHeaders)).status,201);
  assert.equal((await act(approveGrant,approverHeaders)).status,200);
  assert.equal((await act({...approveGrant,action:"rejected"},approverHeaders)).status,409);
  assert.deepEqual((await (await proposalQueue(new Request(endpoint,{headers:outsideHeaders}))).json()).proposals,[]);
  const executorToken=await issue(admin,"relay","remover",scope.source,undefined,org);
  const jobRequest=(params, token=executorToken)=>executorAction(new Request("http://localhost/api/v1/grant-executions?"+new URLSearchParams(params),
    {method:"POST",headers:{authorization:"Bearer "+token}}));
  process.env.REMEDIATION_EXECUTORS=JSON.stringify({[org]:["remover"]});
  assert.equal((await postReview(new Request(endpoint,{method:"POST",headers:{authorization:"Bearer "+executorToken},
    body:JSON.stringify(candidate)}))).status,403);
  assert.equal((await jobRequest({action:"claim"},relaySecret)).status,403);
  assert.equal((await act({action:"queue",id},approverHeaders)).status,201);
  assert.equal((await act({action:"queue",id},approverHeaders)).status,200);
  const poll = (token=relaySecret,policyId=candidate.policy.id) => requestVerification(new Request(
    "http://localhost/api/v1/verification-requests?"+new URLSearchParams({policy:policyId}),
    {method:"POST",headers:{authorization:"Bearer "+token}}));
  assert.equal((await poll(executorToken)).status,403);
  assert.equal(await (await poll()).json(),null);
  const job=await (await jobRequest({action:"claim"})).json();
  assert.equal(job.proposal_id,id);
  assert.equal(await (await jobRequest({action:"claim"})).json(),null);
  await admin.query(await readFile("relay/grant-executor-setup.sql","utf8"));
  const targetClient=await admin.connect();
  try {
    const authorize=async ()=>(await (await jobRequest({action:"preflight",lease:job.lease})).json()).authorized;
    assert.equal(await executeGrant(targetClient,{...job,target:{...job.target,tableOid:"0"}},authorize),"precondition_failed");
    assert.equal(await executeGrant(targetClient,job,async()=>false),"precondition_failed");
    await targetClient.query("GRANT SELECT(id) ON public.kyc TO reader");
    assert.equal(await executeGrant(targetClient,job,authorize),"precondition_failed");
    await targetClient.query("REVOKE SELECT(id) ON public.kyc FROM reader");
    assert.equal(await executeGrant(targetClient,job,authorize),"revoked");
    assert.equal((await targetClient.query("SELECT has_table_privilege('reader','public.kyc','SELECT') AS granted")).rows[0].granted,false);
    // Lose the response after the target commit. A new grant must survive reconciliation.
    await targetClient.query("GRANT SELECT ON public.kyc TO reader");
    await admin.query("UPDATE grant_executions SET lease_until=now() WHERE proposal_id=$1",[id]);
    const retry=await (await jobRequest({action:"claim"})).json();
    assert.equal(retry.attempts,2);
    assert.equal((await jobRequest({action:"finish",lease:job.lease,outcome:"revoked"})).status,409);
    assert.equal(await executeGrant(targetClient,retry,()=>assert.fail("Reconciliation must not perform a second write")),"revoked");
    assert.equal((await targetClient.query("SELECT has_table_privilege('reader','public.kyc','SELECT') AS granted")).rows[0].granted,true);
    assert.equal((await jobRequest({action:"finish",lease:retry.lease,outcome:"revoked"})).status,200);
    assert.equal((await jobRequest({action:"finish",lease:retry.lease,outcome:"revoked"})).status,200);
  } finally { targetClient.release(); }
  assert.equal(await (await poll(otherOrg)).json(),null);
  assert.equal(await (await poll(relaySecret,"unrelated-policy")).json(),null);
  const polls=await Promise.all([poll(),poll()].map(async response=>(await response).json()));
  assert.equal(polls.filter(Boolean).length,1);
  assert.equal(polls.find(Boolean).proposal_id,id);
  assert.equal(polls.find(Boolean).employee,candidate.rows[0].employeeId);
  await admin.query("UPDATE grant_executions SET verification_requested_at=now()-interval '6 minutes' WHERE proposal_id=$1",[id]);
  assert.equal((await (await poll()).json()).proposal_id,id);
  const loadProposal = async () => (await (await proposalQueue(req)).json()).proposals.find(p=>p.id===id);
  const pending = await loadProposal();
  assert.deepEqual(pending.verification_attempts.map(a=>a.reason),["retry","initial"]);
  assert.ok(pending.verification_attempts.every(a=>a.collector==="runtime-relay"));
  assert.ok(Date.parse(pending.next_collection_at)>Date.parse(pending.checked_at));
  assert.ok(Date.parse(pending.verification_due_at)>Date.parse(pending.checked_at));
  await admin.query("UPDATE grant_executions SET finished_at=now()-interval '16 minutes' WHERE proposal_id=$1",[id]);
  const delayed = await loadProposal();
  assert.ok(delayed.verification_due_at);
  assert.ok(Date.parse(delayed.verification_due_at)<=Date.parse(delayed.checked_at));
  const notifications=[];
  const receiver=createServer(async (request,response)=>{
    let body="";
    for await (const chunk of request) body+=chunk;
    const event=JSON.parse(body);
    if (event.condition==="verification_overdue") notifications.push(event);
    response.writeHead(204).end();
  });
  await new Promise(resolve=>receiver.listen(0,"127.0.0.1",resolve));
  t.after(()=>new Promise(resolve=>receiver.close(resolve)));
  const monitor=()=>run(process.execPath,["scripts/collection-monitor.mjs","--once"],{env:{
    ...process.env,DATABASE_URL:urls[1],COMPLYOS_MONITOR_ORGANIZATION:org,
    ALERT_WEBHOOK_URL:"http://127.0.0.1:"+receiver.address().port,ALERT_WEBHOOK_SECRET:"test".repeat(12)
  }});
  await Promise.all([monitor(),monitor()]);
  assert.deepEqual(notifications.map(n=>[n.transition,n.proposalId,n.recipient]),[["opened",id,"remediation-reviewer"]]);
  const assigned=async headers=>(await (await alerts(new Request(endpoint,{headers}))).json()).assigned;
  assert.deepEqual((await assigned(approverHeaders)).map(a=>a.proposal_id),[id]);
  assert.deepEqual(await assigned(req.headers),[]);
  assert.deepEqual(await assigned(outsideHeaders),[]);
  await admin.query("UPDATE grant_executions SET finished_at=$2 WHERE proposal_id=$1",[id,pending.finished_at]);
  candidate.observedAt=new Date(start+300).toISOString();
  dbFact.observedAt=candidate.observedAt;
  target.review=await save(candidate);
  const nextProposal=await (await act(target)).json();
  await save({...candidate,observedAt:new Date(start+400).toISOString(),rows:[]});
  assert.equal((await act({id:nextProposal.id,action:"approved"},approverHeaders)).status,409);
  assert.equal((await act({id:nextProposal.id,action:"rejected"},approverHeaders)).status,201);
  await admin.query("UPDATE grant_executions SET finished_at=now()-interval '22 minutes',verification_requested_at=NULL WHERE proposal_id=$1",[id]);
  const oldPartial=await collect(12 * 60000,[]); // observed 18 minutes ago
  oldPartial.policy=candidate.policy;
  oldPartial.rows[0].evidence.observations.find(o=>o.kind==="postgres.catalog-select").coverage="partial";
  await save(oldPartial);
  assert.equal((await (await poll()).json()).proposal_id,id);
  assert.equal((await loadProposal()).verification_attempts[0].reason,"inconclusive");
  const incomplete=await collect(Date.now()-start,[]);
  incomplete.policy=candidate.policy;
  incomplete.rows[0].evidence.observations.find(o=>o.kind==="postgres.catalog-select").coverage="partial";
  await save(incomplete);
  await admin.query("UPDATE grant_executions SET verification_requested_at=NULL WHERE proposal_id=$1",[id]);
  assert.equal(await (await poll()).json(),null); // inconclusive observations have a longer retry interval
  await monitor();
  assert.deepEqual(notifications.map(n=>n.transition),["opened"]);
  const postChange=await buildAccessReport(scope,{...policy,id:candidate.policy.id},(sql,params)=>admin.query(sql,params));
  const postId=await save(postChange);
  await monitor();
  assert.deepEqual(await assigned(approverHeaders),[]);
  assert.deepEqual(notifications.map(n=>n.transition),["opened","resolved"]);
  assert.equal(notifications[1].verificationReview,postId);
  assert.match(notifications[1].detail,/remaining access/);
  const queue=(await (await proposalQueue(req)).json()).proposals;
  assert.equal(queue.find(p=>p.id===id).account,candidate.rows[0].databaseRole);
  assert.equal(queue.find(p=>p.id===id).verification_result,"access_remains");
  assert.equal(queue.find(p=>p.id===id).verification_review,postId);
  assert.equal(queue.find(p=>p.id===id).reviewer,"remediation-reviewer");
  await admin.query("REVOKE SELECT ON public.kyc FROM reader");
  const verifiedReview=await buildAccessReport(scope,{...policy,id:candidate.policy.id},(sql,params)=>admin.query(sql,params));
  const verifiedId=await save(verifiedReview);
  await admin.query("UPDATE grant_executions SET verification_requested_at=NULL WHERE proposal_id=$1",[id]);
  assert.equal(await (await poll()).json(),null);
  const verifiedQueue=await (await proposalQueue(req)).json();
  const verifiedJob=verifiedQueue.proposals.find(p=>p.id===id);
  assert.equal(verifiedJob.verification_due_at,null);
  assert.equal(verifiedJob.verification_attempts.length,3);
  assert.equal(verifiedJob.verification_result,"verified_removed");
  assert.equal(verifiedJob.verification_review,verifiedId);
  const history = async () => (await (await incidents(req)).json()).filter(row => row.policy_id === incidentPolicy.id);
  const opening = await collect(1000,["reader"]);
  const openId = await save(opening);
  await save(opening);
  await save(await collect(5000,["reader"]));
  const partial = await collect(6000,[]);
  partial.rows[0].evidence.observations.find(o => o.kind === "postgres.catalog-select").coverage = "partial";
  await save(partial);
  const wrongAccount = await collect(7000,[]);
  wrongAccount.rows[0].databaseRole = "other-account";
  await save(wrongAccount);
  await save({...await collect(8000,[]),rows:[]});
  const stale = await collect(9000,[]);
  stale.rows[0].evidence.observations.find(o => o.kind === "postgres.catalog-select").observedAt = opening.observedAt;
  await save(stale);
  // An opposing finding at the same instant prevents an ambiguous closure.
  await save(await collect(5000,[]));
  const [open] = await history();
  assert.equal(open.opening_review,openId);
  assert.equal(open.findings,2);
  assert.equal(open.verified_at,null);
  const entry = {id:randomUUID(),review:openId,employee:open.employee,resource:open.resource,type:"take_ownership",note:""};
  const record = (body, auth=req.headers) => {
    const headers = new Headers(auth);
    headers.set("content-type","application/json");
    return recordActivity(new Request(endpoint,{method:"POST",headers,body:JSON.stringify(body)}));
  };
  assert.equal((await record(entry,{})).status,401);
  assert.equal((await record({...entry,type:"close"})).status,400);
  assert.equal((await record({...entry,type:"investigation"})).status,400);
  assert.equal((await record(entry,outsideHeaders)).status,404);
  assert.equal((await record(entry)).status,201);
  assert.equal((await record(entry)).status,200);
  assert.equal((await record({...entry,note:"different"})).status,409);
  assert.equal((await record({...entry,id:randomUUID(),type:"manual_remediation",note:"DBA removed the grant"})).status,201);
  const [worked] = await history();
  assert.equal(worked.owner,"runtime-reviewer");
  assert.equal(worked.verified_at,null);
  assert.equal(worked.activity.length,2);
  assert.equal(worked.activity[1].note,"DBA removed the grant");
  await save(await collect(12000,["reader"]));
  const closedId = await save(await collect(10000,[])); // late verification splits the recurrence
  const [reopened,closed] = await history();
  assert.equal(reopened.findings,1);
  assert.equal(reopened.verification_review,null);
  assert.equal(closed.verification_review,closedId);
  assert.equal(closed.opening_review,openId);
  assert.equal(closed.activity.length,2);
  assert.equal(reopened.owner,null);
  assert.deepEqual(reopened.activity,[]);
  await save(await collect(500,["reader"]));
  const earlierOpening = (await history()).find(episode => episode.verified_at);
  assert.notEqual(earlierOpening.opening_review,openId);
  assert.equal(earlierOpening.owner,worked.owner);
  assert.equal(earlierOpening.activity.length,2);
  assert.equal((await record({...entry,review:closedId})).status,404);
  assert.deepEqual(await (await incidents(new Request(endpoint,{headers:outsideHeaders}))).json(),[]);
  assert.equal((await incidents(new Request(endpoint))).status,401);
  const receipt = await saveEvidence({ source: "runtime-device" }, org);
  assert.equal((await evidenceById(receipt, org)).observation.source, "runtime-device");
  const batch = { id: randomUUID(), source: "runtime-source", policy: "hr.postgres.offboarding/v1",
    observed: new Date(0).toISOString(), results: [] };
  const post = () => upload(new Request("http://localhost/api/assessments", {
    method: "POST", headers: {authorization: "Bearer " + relaySecret}, body: JSON.stringify(batch),
  }));
  assert.equal((await post()).status, 200);
  assert.equal((await (await assessments(req)).json())[0].id, batch.id);
  assert.equal((await (await health(req)).json())[0].source, "runtime-source");
  await run(process.execPath, ["scripts/collection-monitor.mjs", "--once"], {
    env: {...process.env, DATABASE_URL:urls[1], COMPLYOS_MONITOR_ORGANIZATION:org, ALERT_WEBHOOK_URL:""},
  });
  const state = await (await alerts(req)).json();
  assert.equal(state.open[0].source, "runtime-source");
  assert.ok(state.checked_at);
  process.env.AUTH_MODE = "oidc";
  assert.equal((await assessments(req)).status, 401);
  assert.equal((await post()).status, 200);
  await revoke(admin, "operator", "runtime-reviewer", org);
  await revoke(admin, "relay", "runtime-relay", org);
  assert.equal((await assessments(req)).status, 401);
  assert.equal((await post()).status, 403);
});
