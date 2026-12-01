"use client";
import { useCallback, useEffect, useState } from "react";
import { Panel } from "../ui/workspace";

async function call(body) {
  const res = await fetch("/api/v1/admin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(data.error || "Request failed");
  return data;
}
function download(name, value) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const when = (t) => (t ? new Date(t).toLocaleString() : "never");

function Secret({ title, children, onClose }) {
  return (
    <div role="alert" style={{ border: "1px solid var(--warning)", borderRadius: 8, padding: 12, margin: "12px 0" }}>
      <strong>{title}</strong>
      <p><small>Shown once. Copy it now into your password or secrets manager.</small></p>
      {children}
      <button onClick={onClose}>I have saved it</button>
    </div>
  );
}

export default function Admin() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [shown, setShown] = useState(null);
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState({ name: "", role: "reviewer", canApprove: false });
  const [connect, setConnect] = useState({ system: "github", value: "", executor: false });
  const [laptop, setLaptop] = useState({ device: "", owner: "", folders: "" });

  const load = useCallback(async () => {
    const res = await fetch("/api/v1/admin");
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(body.error || "Settings unavailable");
      setData(null);
      return;
    }
    setError("");
    setData(body);
  }, []);
  useEffect(() => { load(); }, [load]);

  async function run(body, after) {
    setBusy(true);
    setError("");
    try {
      const result = await call(body);
      after?.(result);
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  if (!data)
    return (
      <Panel title="Administration">
        <p role="alert">{error || "Loading…"}</p>
        <p>
          To manage your organization here, sign in with an individual account that has the admin role. For the first
          administrator, run on the server: <code>node scripts/identity.mjs issue operator your-name admin</code> with
          <code> AUTH_MODE=named</code>.
        </p>
      </Panel>
    );
  const operators = data.identities.filter((i) => i.kind === "operator");
  const relays = data.identities.filter((i) => i.kind === "relay");
  const oidc = data.operatorsManagedBy === "identity provider";
  return (
    <>
      <p>Organization <strong>{data.organization}</strong> · signed in as {data.you} · sign-in mode {data.mode}</p>
      {error && <p role="alert" data-tone="critical">{error}</p>}
      {shown && (
        <Secret title={shown.title} onClose={() => setShown(null)}>
          <pre style={{ whiteSpace: "pre-wrap" }}>{shown.body}</pre>
          {shown.file && <button onClick={() => download(shown.file.name, shown.file.value)}>Download {shown.file.name}</button>}{" "}
        </Secret>
      )}

      <Panel title="People">
        {oidc ? (
          <p>People sign in through your identity provider. Manage their roles there.</p>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); run({ op: "invite", ...invite }, (r) => { setInvite({ name: "", role: "reviewer", canApprove: false }); setShown({ title: "Password for " + r.name, body: "User name: " + r.name + "\nPassword: " + r.password + (r.pendingRequest ? "\n\nThe admin role or approval right is waiting for a second administrator to confirm it below." : "") }); }); }}>
            <label>Name <input value={invite.name} onChange={(e) => setInvite({ ...invite, name: e.target.value })} placeholder="priya.shah@company.com" required /></label>{" "}
            <label>Role <select value={invite.role} onChange={(e) => setInvite({ ...invite, role: e.target.value })}>
              <option value="reviewer">Reviewer (read, request removals)</option>
              <option value="analyst">Analyst (reviewer + AI)</option>
              <option value="admin">Admin (analyst + settings)</option>
            </select></label>{" "}
            <label><input type="checkbox" checked={invite.canApprove} onChange={(e) => setInvite({ ...invite, canApprove: e.target.checked })} /> Can approve removals</label>{" "}
            <button disabled={busy}>Invite</button>
          </form>
        )}
        <table>
          <thead><tr><th>Name</th><th>Role</th><th>Approver</th><th>Added</th><th></th></tr></thead>
          <tbody>
            {operators.map((o) => (
              <tr key={o.name} data-tone={o.revoked_at ? "unknown" : undefined}>
                <td>{o.name}{o.name === data.you ? " (you)" : ""}</td>
                <td>
                  {o.revoked_at || oidc ? o.role : (
                    <select disabled={busy} value={o.role} onChange={(e) => run({ op: "update", name: o.name, role: e.target.value, canApprove: o.can_approve })}>
                      <option value="reviewer">reviewer</option><option value="analyst">analyst</option><option value="admin">admin</option>
                    </select>
                  )}
                </td>
                <td>
                  {o.revoked_at || oidc ? (o.can_approve ? "Yes" : "No") : (
                    <input type="checkbox" aria-label={"Approver " + o.name} disabled={busy} checked={o.can_approve}
                      onChange={(e) => run({ op: "update", name: o.name, role: o.role, canApprove: e.target.checked })} />
                  )}
                </td>
                <td>{when(o.created_at)}{o.created_by ? " by " + o.created_by : ""}</td>
                <td>{o.revoked_at ? "Revoked " + when(o.revoked_at) : o.name !== data.you && (
                  <button disabled={busy} onClick={() => confirm("Revoke " + o.name + "?") && run({ op: "revoke", kind: "operator", name: o.name })}>Revoke</button>
                )}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <h3>Waiting for a second administrator</h3>
        <p><small>Making someone an admin, or letting them approve removals, takes effect only when a different
          administrator confirms it. One person can therefore never create and approve their own removals.
          With a single administrator, the server administrator names the first approver with
          <code> node scripts/identity.mjs set-approver operator NAME yes</code>, or use your identity provider (SCIM roles).</small></p>
        {(data.privilegeRequests ?? []).filter((r) => r.state === "pending").length ? (
          <table>
            <thead><tr><th>Person</th><th>Change</th><th>Requested</th><th></th></tr></thead>
            <tbody>
              {data.privilegeRequests.filter((r) => r.state === "pending").map((r) => (
                <tr key={r.id}>
                  <td>{r.target}</td>
                  <td>{r.role}{r.can_approve ? " · can approve removals" : ""}</td>
                  <td>{when(r.requested_at)} by {r.requested_by}</td>
                  <td>
                    {r.requested_by !== data.you && r.target !== data.you && (
                      <button disabled={busy} onClick={() => run({ op: "decide_privilege", id: r.id, decision: "confirm" })}>Confirm</button>
                    )}{" "}
                    <button disabled={busy} onClick={() => run({ op: "decide_privilege", id: r.id, decision: "cancel" })}>Cancel</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p><small>Nothing waiting.</small></p>}
      </Panel>

      <Panel title="Connect a system">
        <p>Creates a read-only relay credential bound to this system, and optionally a separate executor credential for approved removals. You then run the relay inside your network with the settings shown.</p>
        <p><small><strong>Your system credentials never come to ComplyOS.</strong> Keep them in your own secret store (AWS Secrets Manager, Azure Key Vault, HashiCorp Vault, Google Secret Manager) or the relay's encrypted store, and give the relay a <em>reference</em> such as <code>aws-sm:complyos/github-reader#token</code>. The relay reads it inside your network when it runs. ComplyOS never stores, receives or logs the value.</small></p>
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

      <Panel title="Single sign-on and user provisioning">
        {data.sso.enabled ? (
          <p>
            SAML single sign-on is on. Give your identity provider the entity ID <code>{data.sso.entityId}</code> and the
            reply (ACS) URL <code>{data.sso.acsUrl}</code>{data.sso.metadataUrl && <>, or the <a href={data.sso.metadataUrl}>metadata file</a></>}.
          </p>
        ) : (
          <p>{data.sso.error ? "Single sign-on is misconfigured: " + data.sso.error : "Single sign-on is off. Set AUTH_MODE=saml and SAML_CONFIG_FILE to turn it on (see the operator guide)."}</p>
        )}
        <p>
          SCIM lets Okta or Entra ID create, update and deactivate ComplyOS users automatically. SCIM base URL:{" "}
          <code>{data.scimUrl}</code>. Roles come from the SCIM roles attribute (reviewer, analyst or admin, plus approver).
        </p>
        <form onSubmit={(e) => { e.preventDefault(); const name = e.target.elements.tokenName.value.trim(); run({ op: "create_scim_token", name }, (r) => setShown({ title: "SCIM token " + r.name, body: "Bearer token for your identity provider:\n" + r.token })); e.target.reset(); }}>
          <label>Token name <input name="tokenName" placeholder="okta" required /></label> <button disabled={busy}>Create SCIM token</button>
        </form>
        {data.scimTokens.length > 0 && (
          <table>
            <thead><tr><th>Token</th><th>Created</th><th></th></tr></thead>
            <tbody>
              {data.scimTokens.map((t) => (
                <tr key={t.name}>
                  <td>{t.name}</td><td>{when(t.created_at)} by {t.created_by}</td>
                  <td>{t.revoked_at ? "Revoked " + when(t.revoked_at) : <button disabled={busy} onClick={() => confirm("Revoke SCIM token " + t.name + "?") && run({ op: "revoke_scim_token", name: t.name })}>Revoke</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      <Panel title="Evidence retention and legal hold">
        <p>
          Set how long each kind of evidence is kept. Older records are deleted once a day, except anything under an active
          legal hold. Every deletion is recorded in the evidence vault. Leave a period empty to keep that evidence forever.
        </p>
        <table>
          <thead><tr><th>Evidence</th><th>Keep for (days)</th><th>Last changed</th></tr></thead>
          <tbody>
            {Object.entries(data.retention.categories).map(([id, label]) => {
              const p = data.retention.policies.find((x) => x.category === id);
              return (
                <tr key={id}>
                  <td>{label}</td>
                  <td>
                    <form onSubmit={(e) => { e.preventDefault(); const v = e.target.elements.days.value.trim(); run({ op: "set_retention", category: id, days: v === "" ? null : Number(v) }); }}>
                      <input name="days" type="number" min="30" max="3650" defaultValue={p?.days ?? ""} placeholder="forever" style={{ width: 90 }} />{" "}
                      <button disabled={busy}>Save</button>
                    </form>
                  </td>
                  <td>{p ? when(p.updated_at) + " by " + p.updated_by : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p>
          <button disabled={busy} onClick={() => run({ op: "retention_preview" }, (r) => setShown({ title: "Retention preview (nothing deleted)",
            body: r.result.length ? r.result.map((x) => `${data.retention.categories[x.category]}: ${x.purged} would be deleted, ${x.held} held, ${x.referenced} still in use`).join("\n") : "No retention periods are set." }))}>
            Preview what would be deleted
          </button>
        </p>
        <h3>Legal holds</h3>
        <form onSubmit={(e) => { e.preventDefault(); const f = e.target.elements; run({ op: "place_hold", name: f.holdName.value, reason: f.holdReason.value,
          scope: f.holdScope.value === "all" ? "all" : f.holdScope.value + ":" + f.holdTarget.value.trim() }); e.target.reset(); }}>
          <label>Name <input name="holdName" placeholder="Litigation 2026-14" required /></label>{" "}
          <label>Covers <select name="holdScope"><option value="all">All evidence</option><option value="employee">One employee</option><option value="source">One source</option></select></label>{" "}
          <label>Employee ID or source <input name="holdTarget" placeholder="EMP104 or github:acme" /></label>{" "}
          <label>Reason <input name="holdReason" placeholder="Requested by legal" /></label>{" "}
          <button disabled={busy}>Place hold</button>
        </form>
        <table>
          <thead><tr><th>Hold</th><th>Covers</th><th>Placed</th><th>Status</th></tr></thead>
          <tbody>
            {data.retention.holds.map((h) => (
              <tr key={h.id}>
                <td>{h.name}<br /><small>{h.reason}</small></td>
                <td>{h.scope === "all" ? "All evidence" : h.scope}</td>
                <td>{when(h.created_at)} by {h.created_by}</td>
                <td>{h.released_at ? "Released " + when(h.released_at) + " by " + h.released_by : (
                  <button disabled={busy} onClick={() => confirm("Release hold " + h.name + "?") && run({ op: "release_hold", id: h.id })}>Release</button>
                )}</td>
              </tr>
            ))}
          </tbody>
        </table>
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

      <TeamsAdmin operators={operators.filter((o) => !o.revoked_at).map((o) => o.name)}
        sources={[...new Set([...(data.connections ?? []).map((c) => c.source), ...(data.laptops ?? []).filter((l) => !l.revoked_at).map((l) => l.device)])]} />

      <Panel title="Settings history">
        <table>
          <thead><tr><th>When</th><th>Who</th><th>Change</th><th>Target</th></tr></thead>
          <tbody>{data.events.map((e, i) => <tr key={i}><td>{when(e.recorded_at)}</td><td>{e.actor}</td><td>{e.action.replace(/_/g, " ")}</td><td>{e.target}</td></tr>)}</tbody>
        </table>
      </Panel>
    </>
  );
}

// Teams: who belongs to which team, and which systems each team owns.
function TeamsAdmin({ operators, sources }) {
  const [teams, setTeams] = useState([]);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const r = await fetch("/api/v1/teams");
    if (r.ok) setTeams((await r.json()).teams);
  }, []);
  useEffect(() => { load(); }, [load]);
  async function run(body) {
    setError("");
    const r = await fetch("/api/v1/teams", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) setError(d.error || "Request failed");
    await load();
  }
  const owner = (source) => teams.find((t) => t.systems.some((s) => s.source === source))?.id ?? "";
  return (
    <Panel title="Teams">
      <p>
        Teams own systems: IT the laptops and endpoint manager, HR the payroll database, Engineering GitHub, and so on. A team's
        <strong> managers</strong> can connect and run their own systems without being administrators; <strong>members</strong> see
        their team's systems and compliance. People in no team, and administrators, see everything.
      </p>
      {error && <p role="alert" data-tone="critical">{error}</p>}
      <form onSubmit={(e) => { e.preventDefault(); const f = e.target.elements; run({ op: "create_team", id: f.teamId.value.trim(), name: f.teamName.value.trim() }); e.target.reset(); }}>
        <label>Team ID <input name="teamId" placeholder="hr" required /></label>{" "}
        <label>Name <input name="teamName" placeholder="Human Resources" required /></label>{" "}
        <button>Create team</button>
      </form>
      {teams.map((t) => (
        <div key={t.id}>
          <h3>{t.name} <small>({t.id})</small></h3>
          <table>
            <thead><tr><th>Person</th><th>Role in team</th></tr></thead>
            <tbody>
              {operators.map((o) => {
                const m = t.members.find((x) => x.operator === o);
                return (
                  <tr key={o}>
                    <td>{o}</td>
                    <td>
                      <select value={m?.role ?? ""} onChange={(e) => run({ op: "set_member", team: t.id, operator: o, role: e.target.value || null })}>
                        <option value="">not in team</option><option value="member">member</option><option value="manager">manager</option>
                      </select>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
      {teams.length > 0 && sources.length > 0 && (
        <>
          <h3>Which team owns each system</h3>
          <table>
            <thead><tr><th>System</th><th>Team</th></tr></thead>
            <tbody>
              {sources.map((s) => (
                <tr key={s}>
                  <td>{s}</td>
                  <td>
                    <select value={owner(s)} onChange={(e) => run({ op: "assign_source", source: s, team: e.target.value || null })}>
                      <option value="">no team</option>
                      {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Panel>
  );
}
