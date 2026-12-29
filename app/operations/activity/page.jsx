"use client";
import { useCallback, useEffect, useState } from "react";
import { Panel } from "../../ui/workspace";

const kinds = {
  "no-device-policy": "Device policy",
  "unmanaged-signin": "Unmanaged device",
  "confidential-download": "Confidential download",
  "mass-download": "Mass download",
  "leaver-download": "Leaver download",
  "bulk-read": "Bulk read",
};
const sourceKinds = { "sign-ins": "Sign-ins", downloads: "File downloads", reads: "Database reads" };
const when = (v) => (v ? new Date(v).toLocaleString() : "—");

function ServiceLogins({ sources, saved, onSaved }) {
  const databases = sources.filter((s) => s.kind === "reads").map((s) => s.source);
  const [source, setSource] = useState("");
  const [roles, setRoles] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    const current = source || databases[0] || "";
    if (current !== source) setSource(current);
    setRoles((saved.find((s) => s.source === current)?.roles ?? []).join(", "));
  }, [source, databases.join(), saved]);
  if (!databases.length) return null;
  async function save(e) {
    e.preventDefault();
    setMessage("");
    const res = await fetch("/api/v1/activity/service-logins", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source, roles: roles.split(/[,\s]+/).filter(Boolean) }) });
    const body = await res.json().catch(() => ({}));
    setMessage(res.ok ? "Saved." : body.error || "Only administrators can change this.");
    if (res.ok) onSaved();
  }
  return (
    <Panel title="Service logins">
      <p>Logins your applications use. Bulk reads by these are expected and not flagged; reads by everyone else&apos;s logins are.</p>
      <form onSubmit={save}>
        <label>Database <select value={source} onChange={(e) => setSource(e.target.value)}>{databases.map((d) => <option key={d}>{d}</option>)}</select></label>
        <label>Logins, separated by commas <input value={roles} onChange={(e) => setRoles(e.target.value)} placeholder="payroll_app, reporting_etl" /></label>
        <button type="submit">Save</button>
        {message && <span role="status"> {message}</span>}
      </form>
    </Panel>
  );
}

export default function Page() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/activity");
      if (!res.ok) throw Error();
      setData(await res.json());
    } catch {
      setError("Activity checks are unavailable.");
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  const findings = data?.findings ?? [];
  const high = findings.filter((f) => f.severity === "high").length;
  return (
    <main>
      <h1>Data leaving the company</h1>
      <p>
        Sign-ins from devices the company does not manage, downloads of confidential files, and bulk reads of sensitive tables.
        ComplyOS reads activity logs and keeps counts per person, device, file and table. It never reads file contents or row values.
      </p>
      {error && <p role="alert">{error}</p>}
      {data && !data.sources.length && (
        <Panel title="Turn the checks on">
          <p>In <a href="/admin">Settings → Connections</a>, open Microsoft Entra ID, Microsoft 365 or a PostgreSQL database and set <b>Activity checks</b> to On. Each one lists the extra read-only permission it needs.</p>
          <ul>
            <li><b>Entra ID</b>: sign-ins from personal or unknown devices, and whether a Conditional Access policy requires a managed device.</li>
            <li><b>Microsoft 365</b>: downloads from libraries the data map marks as confidential, mass downloads, and downloads by people who have left.</li>
            <li><b>PostgreSQL</b>: people&apos;s logins reading many rows from sensitive tables.</li>
          </ul>
        </Panel>
      )}
      {data && data.sources.length > 0 && (
        <>
          <Panel title={findings.length ? `${findings.length} finding${findings.length === 1 ? "" : "s"}, ${high} high` : "No findings"}>
            {findings.length === 0 ? <p>Nothing in the latest activity needs attention.</p> : (
              <table>
                <thead><tr><th>Severity</th><th>What</th><th>Who</th><th>Details</th><th>When</th><th>What to do</th></tr></thead>
                <tbody>
                  {findings.map((f) => (
                    <tr key={f.id}>
                      <td data-tone={f.severity === "high" ? "critical" : "warning"}>{f.severity}</td>
                      <td>{kinds[f.kind] ?? f.kind}<br /><small>{f.title}</small></td>
                      <td>{f.person ?? f.account ?? "Whole tenant"}{f.employeeId ? <><br /><small>{f.employeeId}{f.leaver ? " · has left" : ""}</small></> : null}</td>
                      <td>{f.detail}<br /><small>{f.source}</small></td>
                      <td><small>{f.last ? when(f.last) : when(f.observedAt)}</small></td>
                      <td><small>{f.fix}</small></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p><small>Mass download: {data.thresholds.massDownloads} files or more in a day. Bulk read: {data.thresholds.bulkRows.toLocaleString("en")} rows or more from one sensitive table between checks. Confidential libraries and tables come from the data map.</small></p>
          </Panel>
          <Panel title="Sources">
            <table>
              <thead><tr><th>System</th><th>Check</th><th>Period</th><th>Status</th></tr></thead>
              <tbody>
                {data.sources.map((s) => (
                  <tr key={s.source + s.kind}>
                    <td>{s.source}</td>
                    <td>{sourceKinds[s.kind] ?? s.kind}</td>
                    <td><small>{s.window?.from ? when(s.window.from) + " – " : ""}{when(s.window?.to ?? s.observedAt)}</small></td>
                    <td data-tone={s.errors?.length ? "warning" : "passing"}>{s.errors?.length ? s.errors.join("; ") : "Complete"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
          <ServiceLogins sources={data.sources} saved={data.serviceLogins} onSaved={load} />
        </>
      )}
    </main>
  );
}
