"use client";
import { useEffect, useState } from "react";
import IncidentInvestigation from "./incident-investigation";

const endpoint = "/api/v1/access-reviews";
const label = run => [run.source, run.policy_id, "v" + run.version, run.observed_at].join(" · ");
const key = row => JSON.stringify([row.employeeId, row.resource]);

function useReviewData(url, keepWhileRefreshing = false) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(url, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw Error();
        const data = await response.json();
        if (!controller.signal.aborted) setResult({ url, data });
      } catch {
        if (!controller.signal.aborted) setResult({ url, error: true });
      }
    }
    load();
    return () => controller.abort();
  }, [url]);
  return url && result && (result.url === url || keepWhileRefreshing) ? result : {};
}

const attemptLabels = {
  initial: "First collection request",
  retry: "Retry after an unanswered request",
  inconclusive: "Follow-up after inconclusive evidence",
  legacy: "Last request recorded before the history upgrade",
};
const overdue = p => p.verification_due_at && Date.parse(p.verification_due_at) <= Date.parse(p.checked_at);

const activityLabels = {
  take_ownership: "Took ownership",
  investigation: "Investigation",
  manual_remediation: "Manual remediation",
};

function IncidentActivity({incident, onSaved}) {
  const [type, setType] = useState("investigation");
  const [note, setNote] = useState("");
  const [attempt, setAttempt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const entry = attempt ?? {id:crypto.randomUUID(), review:incident.opening_review,
        employee:incident.employee, resource:incident.resource, type, note};
      setAttempt(entry);
      const response = await fetch("/api/v1/access-incidents", {method:"POST",
        headers:{"Content-Type":"application/json"}, body:JSON.stringify(entry)});
      if (!response.ok) throw Error("Could not save activity (" + response.status + ").");
      setNote("");
      setAttempt(null);
      onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return <>
    <p>Owner · {incident.owner ?? "Unassigned"}</p>
    {incident.activity?.length > 0 && <ol aria-label="Incident history">
      {incident.activity.map(entry => <li key={entry.id}>{activityLabels[entry.type]} · {entry.actor} · {entry.recorded_at}
        {entry.note && <p>{entry.note}</p>}</li>)}
    </ol>}
    {incident.can_record && <form onSubmit={submit}>
      <fieldset disabled={busy}><legend>Record incident activity</legend>
        <label>Activity <select value={type} onChange={e => {setType(e.target.value); setAttempt(null);}}>
          <option value="investigation">Investigation</option>
          <option value="take_ownership">Take ownership</option>
          <option value="manual_remediation">Manual remediation</option>
        </select></label>
        <label>Note <textarea value={note} maxLength={2000} required={type !== "take_ownership"}
          onChange={e => {setNote(e.target.value); setAttempt(null);}} /></label>
        <button type="submit">{busy ? "Saving…" : "Save activity"}</button>
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </form>}
  </>;
}

export default function AccessReviews({ view = "all" }) {
  const show = (part) => view === "all" || view === part;
  const [refresh, setRefresh] = useState(0);
  const [activityRefresh, setActivityRefresh] = useState(0);
  const [selected, setSelected] = useState("");
  const [replayId, setReplayId] = useState("");
  const [baseline, setBaseline] = useState("");
  const index = useReviewData(endpoint + "?refresh=" + refresh);
  const incidents = useReviewData("/api/v1/access-incidents?refresh=" + refresh + "-" + activityRefresh, true);
  const proposals = useReviewData("/api/v1/grant-proposals?refresh=" + refresh + "-" + activityRefresh, true);
  const [overdueOnly, setOverdueOnly] = useState(false);
  const proposalRows = proposals.data?.proposals ?? [];
  const hasProposals = proposalRows.length > 0;
  useEffect(() => {
    if (!hasProposals) return;
    let frame;
    function followProposalLink() {
      const id = window.location.hash.slice(1);
      if (!id.startsWith("proposal-")) return;
      setOverdueOnly(false);
      frame = window.requestAnimationFrame(() => {
        const target = document.getElementById(id);
        if (target instanceof HTMLDetailsElement) {
          target.open = true;
          target.scrollIntoView();
        }
      });
    }
    followProposalLink();
    window.addEventListener("hashchange", followProposalLink);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("hashchange", followProposalLink);
    };
  }, [hasProposals]);
  const lateProposals = proposalRows.filter(overdue);
  const monitoring = proposalRows.some(p => p.verification_due_at || ["queued","leased"].includes(p.execution_state));
  useEffect(() => {
    if (!monitoring) return;
    const timer = setInterval(() => setRefresh(value => value + 1), 60000);
    return () => clearInterval(timer);
  }, [monitoring]);
  const [proposalMessage, setProposalMessage] = useState("");
  const [savingProposal, setSavingProposal] = useState(false);
  async function submitProposal(input) {
    setSavingProposal(true);
    try {
      const response = await fetch("/api/v1/grant-proposals",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify(input)});
      if (!response.ok) throw Error(await response.json());
      setProposalMessage(input.action === "propose" ? "Proposal recorded for independent review." : input.action === "queue" ? "Execution queued." : "Decision recorded.");
      setActivityRefresh(value => value + 1);
    } catch (error) { setProposalMessage(error.message); }
    finally { setSavingProposal(false); }
  }
  const runs = index.data ?? [];
  const current = runs.find(run => run.id === selected) ?? runs[0];
  const older = current ? runs.filter(run => run.source === current.source && run.policy_id === current.policy_id &&
    Date.parse(run.observed_at) < Date.parse(current.observed_at)) : [];
  const replay = useReviewData(current && replayId === current.id && "/api/v1/policy-registry?review=" + current.id + "&refresh=" + refresh);
  const previous = older.find(run => run.id === baseline);
  const latest = useReviewData(current && endpoint + "?id=" + current.id + "&refresh=" + refresh);
  const prior = useReviewData(previous && endpoint + "?id=" + previous.id + "&refresh=" + refresh);
  const before = new Map(prior.data?.rows.map(row => [key(row), row]));
  const now = new Set(latest.data?.rows.map(key));
  return <section id="personal-data">
    {show("reviews") && <h2>Personal-data access reviews</h2>}
    <button onClick={() => setRefresh(value => value + 1)}>Refresh</button>
    {show("incidents") && <section id="access-incidents">
      <h3>Excess-access incidents</h3>
      {incidents.error && <p role="alert">Incidents unavailable. Refresh reviews to retry.</p>}
      {incidents.data?.length === 0 && <p>No excess-access findings in collected reviews.</p>}
      {incidents.data?.map(incident => <details key={JSON.stringify([incident.opening_review, incident.employee, incident.resource])}>
        <summary>{incident.verified_at ? "Verified closed" : "Open"} · {incident.employee} · {incident.resource.join(".")}</summary>
        <p>{incident.source} · Policy {incident.policy_id} · Database role {incident.account}</p>
        <p>{incident.findings} excess-access findings · First seen {incident.opened_at} · Last seen {incident.last_excess_at}</p>
        <IncidentActivity incident={incident} onSaved={() => setActivityRefresh(value => value + 1)} />
        <IncidentInvestigation incident={incident} />
        <button onClick={() => { setSelected(incident.opening_review); setBaseline(""); }}>View opening review</button>
        {incident.verified_at && <p>Access removal verified {incident.verified_at} · <button onClick={() => {
          setSelected(incident.verification_review); setBaseline("");
        }}>View verification review</button></p>}
      </details>)}
    </section>}
    {show("remediation") && <section id="grant-proposals">
      <h3>Grant-removal proposals</h3>
      {proposalMessage && <p role="status">{proposalMessage}</p>}
      {proposals.error && <p role="alert">Grant proposals unavailable. Refresh reviews to retry.</p>}
      {proposals.data?.proposals.length === 0 && <p>No proposals submitted.</p>}
      {proposalRows.length > 0 && <label><input type="checkbox" checked={overdueOnly}
        onChange={event => setOverdueOnly(event.target.checked)} /> Show overdue verifications ({lateProposals.length})</label>}
      {overdueOnly && proposals.data && lateProposals.length === 0 && <p>No overdue verifications.</p>}
      {(overdueOnly ? lateProposals : proposalRows).map(p => <details key={p.id} id={"proposal-" + p.id}>
        <summary>{overdue(p) && "Verification overdue · "}{p.status} · Remove SELECT from {p.account} on {p.resource.join(".")}</summary>
        <p>Source {p.source} · Employee {p.employee} · Policy {p.policy_id} v{p.version}</p>
        <p>Proposed by {p.proposer} · {p.created_at}</p>
        <button onClick={() => {setSelected(p.review_id); setBaseline("");}}>View supporting review</button>
        {!p.current && <p>The supporting review is no longer current.</p>}
        {p.reviewer && <p>Reviewed by {p.reviewer} · {p.decided_at}</p>}
        {p.can_queue && <button disabled={savingProposal} onClick={() => submitProposal({id:p.id,action:"queue"})}>Queue approved removal</button>}
        {p.execution_state && <p>Execution · {(p.verification_result || p.execution_state).replaceAll("_"," ")}
          {p.outcome && " · " + p.outcome.replaceAll("_"," ")}</p>}
        {p.verification_due_at && <p>Verification due {p.verification_due_at} · {Date.parse(p.next_collection_at) <= Date.parse(p.checked_at)
          ? "Eligible for collection now" : "Next eligible collection " + p.next_collection_at}</p>}
        {p.execution_state === "awaiting_verification" && !p.verification_attempts?.length && <p>No collection requests recorded.</p>}
        {p.verification_attempts?.length > 0 && <details>
          <summary>Verification collection history</summary>
          <ol>{p.verification_attempts.map(entry => <li key={entry.requested_at}>
            {entry.requested_at} · {attemptLabels[entry.reason]}{entry.collector && " · " + entry.collector}
          </li>)}</ol>
        </details>}
        {p.verification_review && <button onClick={() => {setSelected(p.verification_review); setBaseline("");}}>View post-change review</button>}
        {p.can_decide && <>
          <button disabled={savingProposal || !p.current} onClick={() => submitProposal({id:p.id,action:"approved"})}>Approve grant removal</button>
          <button disabled={savingProposal} onClick={() => submitProposal({id:p.id,action:"rejected"})}>Reject proposal</button>
        </>}
      </details>)}
    </section>}
    {show("reviews") && <>
    {(index.error || latest.error || prior.error) && <p role="alert">Access review unavailable. Refresh to retry.</p>}
    {index.data && !runs.length && <p>No policy reviews submitted yet.</p>}
    {current && <>
      <p><label>Assessment <select value={current.id} onChange={event => { setSelected(event.target.value); setBaseline(""); }}>
        {runs.map(run => <option key={run.id} value={run.id}>{label(run)}</option>)}
      </select></label></p>
      <label>Compare with <select value={previous?.id ?? ""} onChange={event => setBaseline(event.target.value)}>
        <option value="">Choose an earlier assessment</option>
        {older.map(run => <option key={run.id} value={run.id}>{label(run)}</option>)}
      </select></label>
    </>}
    {latest.data && <>
      <p>Policy {latest.data.policy.reference} · Reviewed by {latest.data.policy.reviewer} · Submitted by {current.submitted_by}</p>
      {latest.data.evaluator && <p>OPA rule {latest.data.evaluator.rule} · Revision {latest.data.evaluator.revision}</p>}
      <button onClick={() => setReplayId(current.id)}>Replay approved policy</button>
      {replay.error && <p role="alert">Policy replay unavailable.</p>}
      {replay.data?.status === "FUTURE_COLLECTION" && <p>Collection time is in the future. Check the relay clock before replay.</p>}
      {replay.data?.status === "NO_EFFECTIVE_REVISION" && <p>No registered policy was effective at collection time.</p>}
      {replay.data?.status === "REPLAYED" && <details open>
        <summary>Replay · Policy version {replay.data.effectiveVersion} · Approved by {replay.data.approvedBy}</summary>
        <p>Effective {replay.data.effectiveAt} · Evaluator {replay.data.evaluatorVersion}</p>
        {replay.data.decisions.map(row => <p key={key(row)}>{row.employeeId} · {row.resource.join(".")} · Recorded {row.recorded} · Replayed {row.replayed}</p>)}
      </details>}
      <p>HR revision {latest.data.hrRevision} · Observed {latest.data.hrObserved}</p>
      {!latest.data.rows.length && <p>No employee and table pairs in this collection.</p>}
      {latest.data.rows.map(row => <details key={key(row)}>
        <summary>{row.employeeId} · {row.resource.join(".")} · {row.outcome}</summary>
        <p>{row.classification ?? "Unclassified"} · Business role {row.businessRole ?? "unknown"} · Database role {row.databaseRole || "unknown"}</p>
        <p>Expected {row.expected ?? "unknown"} · Observed {row.observed ?? "unknown"}</p>
        {latest.data.saviynt && <section>
          <h3>Saviynt governance evidence</h3>
          <p>{latest.data.saviynt.analyticsName} · Collected {latest.data.saviynt.observedAt}</p>
          {latest.data.saviynt.coverage === "unavailable" ? <p>Governance coverage unavailable.</p>
            : row.governance?.length ? row.governance.map(record => <p key={record.recordId}>
              {record.entitlement} · {record.status} · Recorded role {record.approvedRole}
              {record.approvedRole !== row.businessRole && " · Different from current HR role"}
              {record.expiresAt && (Date.parse(record.expiresAt) <= Date.parse(latest.data.observedAt) ? " · Expired " : " · Expires ") + record.expiresAt}
              {" · Record "}{record.recordId}
            </p>) : <p>No matching record in this analytics control.</p>}
        </section>}
        {row.exception && <p>Exception {row.exception.reference} · Approved by {row.exception.approver} · Expires {row.exception.until}</p>}
        {prior.data && <p>Previous outcome {before.get(key(row))?.outcome ?? "Outside earlier scope"} · Previous observed access {before.get(key(row))?.observed ?? "unknown"}</p>}
        {proposals.data?.can_propose && row.outcome === "EXCESS_ACCESS" && row.evidence.directTableSelect === true &&
          <button disabled={savingProposal} onClick={() => submitProposal({action:"propose",review:current.id,
            employee:row.employeeId,resource:row.resource})}>Propose removing direct SELECT from {row.databaseRole}</button>}
        <pre>{JSON.stringify(row.evidence, null, 2)}</pre>
      </details>)}
      {prior.data?.rows.filter(row => !now.has(key(row))).map(row => <p key={key(row)}>
        {row.employeeId} · {row.resource.join(".")} · Outside current scope · Previously {row.outcome}
      </p>)}
    </>}
    </>}
  </section>;
}
