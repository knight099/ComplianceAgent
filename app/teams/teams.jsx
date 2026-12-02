"use client";
import { useCallback, useEffect, useState } from "react";
import { Panel } from "../ui/workspace";

const when = (t) => (t ? new Date(t).toLocaleString() : "never");
const systems = [["postgres", "Database (PostgreSQL)"], ["github", "GitHub"], ["aws", "AWS"], ["entra", "Microsoft Entra ID"], ["m365", "Microsoft 365"], ["mysql", "MySQL"], ["sqlserver", "SQL Server"], ["okta", "Okta"], ["ad", "Active Directory"], ["snowflake", "Snowflake"], ["manageengine", "ManageEngine Endpoint Central (laptops)"], ["jamf", "Jamf Pro (Macs)"], ["crowdstrike", "CrowdStrike Falcon"], ["zoho-people", "Zoho People (HR)"], ["workday", "Workday (HR)"], ["darwinbox", "Darwinbox (HR)"]];

async function post(body) {
  const res = await fetch("/api/v1/teams", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(data.error || "Request failed");
  return data;
}

export default function Teams() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [shown, setShown] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const res = await fetch("/api/v1/teams");
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return setError(body.error || "Teams unavailable");
    setData(body);
  }, []);
  useEffect(() => { load(); }, [load]);
  async function run(body, after) {
    setBusy(true);
    setError("");
    try {
      const r = await post(body);
      after?.(r);
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  if (!data) return <Panel title="Teams">{error ? <p role="alert" data-tone="critical">{error}</p> : <p>Loading…</p>}</Panel>;
  return (
    <>
      <p>
        Each team owns its systems: for example IT owns laptops and the endpoint manager, HR the payroll database and HR system,
        Engineering GitHub. Team managers connect their own systems; everyone in a team sees the compliance of that team's systems.
        Credentials for those systems stay in your own secret store and are read only by the relay inside your network.
      </p>
      {error && <p role="alert" data-tone="critical">{error}</p>}
      {shown && (
        <div role="alert" style={{ border: "1px solid var(--warning)", borderRadius: 8, padding: 12, margin: "12px 0" }}>
          <strong>{shown.title}</strong>
          <p><small>Shown once. Give these settings to whoever runs the relay; keep credentials as references to your secret store.</small></p>
          <pre style={{ whiteSpace: "pre-wrap" }}>{shown.body}</pre>
          <button onClick={() => setShown(null)}>I have saved it</button>
        </div>
      )}
      {!data.teams.length && <Panel title="No teams yet"><p>{data.admin ? "Create teams in Settings → Teams." : "You are not in a team. Ask an administrator to add you."}</p></Panel>}
      {data.teams.map((t) => (
        <Panel key={t.id} title={t.name + (t.myRole ? " · you are " + (t.myRole === "admin" ? "an administrator" : "a " + t.myRole) : "")}>
          <p>
            <span data-tone={t.open ? "critical" : "passing"}>{t.open} open {t.open === 1 ? "problem" : "problems"}</span>
            {" · "}{t.removalsInProgress} removals in progress
            {t.notReporting > 0 && <> · <span data-tone="warning">{t.notReporting} not reporting in the last 24 hours</span></>}
            {" · "}{t.members.length} {t.members.length === 1 ? "member" : "members"}
          </p>
          {t.systems.length ? (
            <table>
              <thead><tr><th>System</th><th>Check</th><th>Status</th><th>Last report</th></tr></thead>
              <tbody>
                {t.systems.map((s, i) => (
                  <tr key={i}>
                    <td>{s.source}</td>
                    <td>{s.kind}</td>
                    <td data-tone={s.open ? "critical" : s.observedAt ? "passing" : "warning"}>{s.detail}</td>
                    <td>{when(s.observedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p><small>No systems yet.</small></p>}
          {["manager", "admin"].includes(t.myRole) && (
            <details>
              <summary>Connect a system or enroll a laptop for {t.name}</summary>
              <form onSubmit={(e) => { e.preventDefault(); const f = e.target.elements;
                run({ op: "connect", team: t.id, system: f.system.value, value: f.value.value.trim(), executor: f.executor.checked },
                  (r) => setShown({ title: "Relay settings for " + r.source, body: [...r.env, "", r.command].join("\n") + (r.executorToken ? "\n\nEXECUTOR_TOKEN=" + r.executorToken : "") })); e.target.reset(); }}>
                <label>System <select name="system">{systems.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>{" "}
                <label>Name, organization, account or tenant <input name="value" required placeholder="payroll-primary" /></label>{" "}
                <label><input type="checkbox" name="executor" /> Also an executor for approved removals</label>{" "}
                <button disabled={busy}>Connect</button>
              </form>
              <form onSubmit={(e) => { e.preventDefault(); const f = e.target.elements;
                run({ op: "enroll", team: t.id, device: f.device.value.trim(), owner: f.owner.value.trim() },
                  (r) => setShown({ title: "Enrollment for laptop " + r.device, body: JSON.stringify(r, null, 2) })); e.target.reset(); }}>
                <label>Laptop name <input name="device" required placeholder="LT-104" /></label>{" "}
                <label>Owner employee ID <input name="owner" placeholder="EMP104" /></label>{" "}
                <button disabled={busy}>Enroll laptop</button>
              </form>
            </details>
          )}
        </Panel>
      ))}
    </>
  );
}
