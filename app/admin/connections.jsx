"use client";
import { useState } from "react";
import { Panel } from "../ui/workspace";
import { download, when, Secret, useAdmin } from "./shared";

export default function Connections() {
  const { data, error, shown, setShown, busy, run } = useAdmin();
  const [connect, setConnect] = useState({ system: "github", value: "", executor: false });
  const [laptop, setLaptop] = useState({ device: "", owner: "", folders: "" });
  if (!data)
    return (
      <Panel title="Connect systems">
        <p role="alert">{error || "Loading…"}</p>
        <p>Connecting systems needs an individual account with the admin role.</p>
      </Panel>
    );
  const relays = data.identities.filter((i) => i.kind === "relay");
  return (
    <>
      {error && <p role="alert" data-tone="critical">{error}</p>}
      {shown && (
        <Secret title={shown.title} onClose={() => setShown(null)}>
          <pre style={{ whiteSpace: "pre-wrap" }}>{shown.body}</pre>
          {shown.file && <button onClick={() => download(shown.file.name, shown.file.value)}>Download {shown.file.name}</button>}{" "}
        </Secret>
      )}
      <Panel title="Connect through a relay">
        <p>Creates a read-only relay credential bound to this system, and optionally a separate executor credential for approved removals. You then run the relay inside your network with the settings shown.</p>
        <p><small><strong>With a relay, your system credentials never come to ComplyOS.</strong> Keep them in your own secret store (AWS Secrets Manager, Azure Key Vault, HashiCorp Vault, Google Secret Manager) or the relay's encrypted store, and give the relay a <em>reference</em> such as <code>aws-sm:complyos/github-reader#token</code>. The relay reads it inside your network when it runs. ComplyOS never stores, receives or logs the value.</small></p>
        <form onSubmit={(e) => { e.preventDefault(); run({ op: "connect", ...connect }, (r) => setShown({
          title: "Relay settings for " + r.source,
          body: ["Read-only relay (" + r.relayName + ")", ...r.env, "", "Run:", r.command, "", "Permissions: " + r.read,
            ...(r.executorToken ? ["", "Executor (" + r.executorName + ")", "EXECUTOR_TOKEN=" + r.executorToken, "Permissions: " + r.executorNeeds] : [])].join("\n"),
        })); }}>
          <label>System <select value={connect.system} onChange={(e) => setConnect({ ...connect, system: e.target.value, executor: false })}>
            {Object.entries(data.catalog).map(([k, c]) => <option key={k} value={k}>{c.label}</option>)}
          </select></label>{" "}
          <label>{data.catalog[connect.system].ask} <input value={connect.value} onChange={(e) => setConnect({ ...connect, value: e.target.value.trim() })} required /></label>{" "}
          {data.catalog[connect.system].executor && <><label><input type="checkbox" checked={connect.executor} onChange={(e) => setConnect({ ...connect, executor: e.target.checked })} /> Also create an executor for removals</label>{" "}</>}
          <button disabled={busy}>Create credentials</button>
        </form>
        {data.connections.length ? (
          <table>
            <thead><tr><th>System</th><th>Source</th><th>Relays</th><th>Executors</th><th>Last collected</th></tr></thead>
            <tbody>
              {data.connections.map((c) => (
                <tr key={c.source}>
                  <td>{c.label}</td><td>{c.source}</td><td>{c.readers.join(", ") || "—"}</td><td>{c.executors.join(", ") || "—"}</td>
                  <td data-tone={c.lastCollected ? "passing" : "warning"}>{when(c.lastCollected)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p><small>No relay connections yet.</small></p>}
        {relays.length > 0 && (
          <details>
            <summary>Relay and executor credentials ({relays.filter((r) => !r.revoked_at).length} active)</summary>
            <table>
              <thead><tr><th>Name</th><th>Source</th><th>Type</th><th>Added</th><th></th></tr></thead>
              <tbody>
                {relays.map((r) => (
                  <tr key={r.name}>
                    <td>{r.name}</td><td>{r.source}</td><td>{r.executor ? "Executor" : "Read-only"}</td><td>{when(r.created_at)}</td>
                    <td>{r.revoked_at ? "Revoked " + when(r.revoked_at) : <button disabled={busy} onClick={() => confirm("Revoke " + r.name + "?") && run({ op: "revoke", kind: "relay", name: r.name })}>Revoke</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}
      </Panel>

      <Panel title="Enroll a Go relay">
        <p>
          The Go relay is a single program for Linux, macOS and Windows. It creates its own key pair on the relay host; only the
          public key is sent here, and every request it makes is signed. Create a one-time enrollment token (valid 24 hours):
        </p>
        <form onSubmit={(e) => { e.preventDefault(); const f = e.target.elements; run({ op: "relay_enrollment", name: f.relayName.value.trim(), source: f.relaySource.value.trim(), executor: f.relayExec.checked },
          (r) => { setShown({ title: "Enrollment token for " + r.name, body: "On the relay host run:\ncomplyos-relay enroll --url " + window.location.origin + " --token " + r.token + "\n\nValid for " + r.expiresInHours + " hours, once." }); e.target.reset(); }); }}>
          <label>Relay name <input name="relayName" placeholder="github-relay-1" required /></label>{" "}
          <label>Source <input name="relaySource" placeholder="github:acme" required /></label>{" "}
          <label><input type="checkbox" name="relayExec" /> Executor for removals</label>{" "}
          <button disabled={busy}>Create enrollment token</button>
        </form>
        {data.relayKeys.length > 0 && (
          <table>
            <thead><tr><th>Relay</th><th>Host</th><th>Key</th><th>Enrolled</th></tr></thead>
            <tbody>{data.relayKeys.map((k) => <tr key={k.key_id}><td>{k.relay_name}</td><td>{k.hostname || "—"}</td><td><code>{k.key_id.slice(0, 12)}…</code></td><td>{when(k.created_at)}{k.revoked_at ? " · revoked" : ""}</td></tr>)}</tbody>
          </table>
        )}
      </Panel>

      <Panel title="Enroll a laptop">
        {!data.laptopEnrollment ? <p>Set DEVICE_KEYS_FILE on the app to enroll laptops here.</p> : (
          <form onSubmit={(e) => { e.preventDefault(); run({ op: "enroll", device: laptop.device, owner: laptop.owner, folders: laptop.folders.split(",").map((f) => f.trim()) },
            (r) => setShown({ title: "Enrollment file for " + r.device, body: "Give this file to IT for this laptop only, then run the installer with it (see the laptop guide).", file: { name: r.device + ".json", value: r } })); }}>
            <label>Laptop name <input value={laptop.device} onChange={(e) => setLaptop({ ...laptop, device: e.target.value })} placeholder="LT-104" required /></label>{" "}
            <label>Owner employee ID <input value={laptop.owner} onChange={(e) => setLaptop({ ...laptop, owner: e.target.value })} placeholder="EMP104" /></label>{" "}
            <label>Folders to scan (comma separated, optional) <input value={laptop.folders} onChange={(e) => setLaptop({ ...laptop, folders: e.target.value })} placeholder="~/Documents/Work" /></label>{" "}
            <button disabled={busy}>Enroll</button>
          </form>
        )}
        {(data.laptops ?? []).length > 0 && (
          <table>
            <thead><tr><th>Laptop</th><th>Enrolled</th><th></th></tr></thead>
            <tbody>
              {data.laptops.map((l) => (
                <tr key={l.device} data-tone={l.revoked_at ? "unknown" : undefined}>
                  <td>{l.device}</td>
                  <td>{when(l.enrolled_at)} by {l.enrolled_by}</td>
                  <td>{l.revoked_at ? "Revoked " + when(l.revoked_at) : (
                    <button disabled={busy} onClick={() => confirm("Revoke laptop " + l.device + "? Its uploads will be refused.") && run({ op: "revoke_laptop", device: l.device })}>Revoke</button>
                  )}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      <Panel title="SIEM and ticketing">
        <p>
          Splunk and Microsoft Sentinel receive every evidence-vault entry and collection alert. ServiceNow and Jira get a ticket
          for each open alert and each access removal, updated at every step and closed when it is resolved, verified, rejected
          or expired. The collection monitor delivers them every minute. Configure them in the integrations file (see docs/integrations.md).
        </p>
        {data.integrations?.length ? (
          <table>
            <thead><tr><th>Integration</th><th>Delivered</th><th>Last success</th><th>Open tickets</th><th>Status</th></tr></thead>
            <tbody>
              {data.integrations.map((i) => (
                <tr key={i.id}>
                  <td>{i.id} <small>({i.kind})</small></td>
                  <td>{i.sent}</td>
                  <td>{when(i.last_success_at)}</td>
                  <td>{["servicenow", "jira"].includes(i.kind) ? i.open_tickets : "—"}</td>
                  <td>{i.consecutive_failures ? <span style={{ color: "var(--critical)" }}>Failing ({i.consecutive_failures}): {i.last_error}</span> : "OK"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p><small>No integrations have run yet.</small></p>}
      </Panel>

    </>
  );
}
