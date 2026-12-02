"use client";
import { useCallback, useEffect, useState } from "react";
import { Panel } from "../ui/workspace";
import { when } from "./shared";

function save(name, content) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/plain" }));
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// Laptop agent: one installer per platform for IT to push through its device management.
export default function LaptopDeployment({ onCount }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState("");
  const [created, setCreated] = useState(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ label: "All company laptops", platform: "both", days: "90", maxDevices: "" });
  const load = useCallback(async () => {
    const res = await fetch("/api/v1/agents", { cache: "no-store" });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { setError(body.error || "Laptop deployment unavailable"); return; }
    setList(body.deployments);
    onCount?.(body.deployments.reduce((n, d) => n + d.enrolled, 0));
  }, [onCount]);
  useEffect(() => { load(); }, [load]);
  async function post(body) {
    setBusy(true); setError("");
    try {
      const res = await fetch("/api/v1/agents", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Error(data.error || "Request failed");
      await load();
      return data;
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  const enrolled = (list ?? []).reduce((n, d) => n + d.enrolled, 0);
  return (
    <Panel title={`Laptop agent · ${enrolled} laptops enrolled`}>
      <p>The agent checks disk encryption (BitLocker or FileVault) and who is a local administrator, every hour. It does not read files, browsing or e-mail. Your IT team installs it with the tool it already uses to manage laptops; employees do nothing.</p>
      <form onSubmit={async (e) => {
        e.preventDefault();
        const r = await post({ op: "create", label: form.label, platform: form.platform, days: Number(form.days), maxDevices: form.maxDevices ? Number(form.maxDevices) : null });
        if (r) { setCreated(r); r.files.forEach((f) => save(f.name, f.content)); }
      }}>
        <label>Name <input value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} required maxLength={120} /></label>
        <label>Laptops <select value={form.platform} onChange={(e) => setForm({ ...form, platform: e.target.value })}>
          <option value="both">Windows and Mac</option><option value="windows">Windows</option><option value="macos">Mac</option></select></label>
        <label>Installer works for (days) <input type="number" min="1" max="365" value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })} /></label>
        <label>Most laptops (optional) <input type="number" min="1" value={form.maxDevices} onChange={(e) => setForm({ ...form, maxDevices: e.target.value })} /></label>
        <button className="primary" disabled={busy}>Create and download the installer</button>
      </form>
      {created && (
        <div role="status" className="card">
          <p data-tone="passing"><strong>Downloaded: {created.files.map((f) => f.name).join(" and ")}.</strong> They contain a deployment key for your account, valid until {when(created.expiresAt)}. Treat them like a password: share them only with your IT team.</p>
          <p><strong>How your IT team installs it</strong></p>
          <ul>
            <li><strong>Microsoft Intune:</strong> Devices → Scripts and remediations → Platform scripts → Add → Windows 10 and later → upload <code>complyos-windows.ps1</code>. Run this script using the logged on credentials: No. Run in 64-bit PowerShell: Yes. Assign to your laptop group. For Macs: Devices → macOS → Shell scripts → upload <code>complyos-macos.sh</code>, run as root.</li>
            <li><strong>ManageEngine Endpoint Central:</strong> Configurations → Add configuration → Custom Script → Computer configuration → upload the script for each platform, run as System, deploy to your laptop group.</li>
            <li><strong>Jamf Pro / Kandji / Mosyle:</strong> add <code>complyos-macos.sh</code> as a script, create a policy that runs it once per computer, scope it to all managed Macs.</li>
            <li><strong>No device management:</strong> on a Windows laptop run the script in PowerShell as administrator; on a Mac run <code>sudo sh complyos-macos.sh</code>.</li>
          </ul>
          <p><small>Laptops appear here as they report, normally within an hour. Running the installer again is safe. To uninstall, run it with <code>-Uninstall</code> (Windows) or <code>uninstall</code> (Mac).</small></p>
          <button onClick={() => setCreated(null)}>Done</button>
        </div>
      )}
      {error && <p role="alert" data-tone="critical">{error}</p>}
      {list?.length > 0 && (
        <table>
          <thead><tr><th>Installer</th><th>Laptops enrolled</th><th>Valid until</th><th></th></tr></thead>
          <tbody>
            {list.map((d) => (
              <tr key={d.id}>
                <td>{d.label}<br /><small>by {d.created_by}, {when(d.created_at)}</small></td>
                <td>{d.enrolled}{d.max_devices ? " of " + d.max_devices : ""}</td>
                <td data-tone={d.revoked_at || new Date(d.expires_at) < new Date() ? "unknown" : undefined}>{d.revoked_at ? "Stopped" : when(d.expires_at)}</td>
                <td>{!d.revoked_at && <button disabled={busy} onClick={() => confirm("Stop this installer? New laptops can no longer enroll with it; enrolled laptops keep reporting.") && post({ op: "revoke", id: d.id })}>Stop new enrollments</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}
