"use client";
import { useCallback, useEffect, useState } from "react";

export async function call(body) {
  const res = await fetch("/api/v1/admin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(data.error || "Request failed");
  return data;
}
export function download(name, value) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const when = (t) => (t ? new Date(t).toLocaleString() : "never");

export function Secret({ title, children, onClose }) {
  return (
    <div role="alert" style={{ border: "1px solid var(--warning)", borderRadius: 8, padding: 12, margin: "12px 0" }}>
      <strong>{title}</strong>
      <p><small>Shown once. Copy it now into your password or secrets manager.</small></p>
      {children}
      <button onClick={onClose}>I have saved it</button>
    </div>
  );
}


export function useAdmin() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [shown, setShown] = useState(null);
  const [busy, setBusy] = useState(false);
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
  return { data, error, shown, setShown, busy, run };
}
