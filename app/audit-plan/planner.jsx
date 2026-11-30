"use client";
import { useEffect, useState } from "react";
import { Panel } from "../ui/workspace";

const systems = {
  hr: "HR directory",
  pg: "PostgreSQL",
  entra: "Microsoft Entra ID",
  aws: "AWS IAM",
  github: "GitHub",
  iga: "Saviynt",
  files: "Microsoft 365",
  devices: "Microsoft Intune",
};

function download(plan) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(plan, null, 2)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "audit-plan.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function AuditPlanner({ onApprove } = {}) {
  const [docs, setDocs] = useState([]);
  const [models, setModels] = useState({});
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [key, setKey] = useState("");
  const [plan, setPlan] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/ai")
      .then((r) => (r.ok ? r.json() : { models: {} }))
      .then((data) => setModels(data.models ?? {}))
      .catch(() => setModels({}));
  }, []);

  async function choose(files) {
    setError("");
    setPlan(null);
    if (files.length > 8 || files.some((f) => !/\.(txt|md)$/i.test(f.name))) {
      setError("Choose up to eight .txt or .md files.");
      return;
    }
    setDocs(await Promise.all(files.map(async (f) => ({ name: f.name, text: await f.text() }))));
  }

  async function build() {
    setBusy(true);
    setError("");
    try {
      const body = { docs };
      if (provider) Object.assign(body, { provider, model, ...(key ? { key } : {}) });
      const res = await fetch("/api/v1/audit-plans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || "The plan could not be built.");
      setPlan(data);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  const providers = Object.keys(models);
  return (
    <>
      <Panel title="1. Policy documents">
        <input type="file" accept=".txt,.md" multiple onChange={(e) => choose(Array.from(e.target.files))} />
        {docs.length > 0 && <p>{docs.map((d) => d.name).join(" · ")}</p>}
      </Panel>
      <Panel title="2. How to read them">
        <label>
          Reader{" "}
          <select
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value);
              setModel(models[e.target.value]?.[0] ?? "");
            }}
          >
            <option value="">Built-in rules (no AI)</option>
            {providers.map((p) => (
              <option key={p} value={p}>
                AI · {p}
              </option>
            ))}
          </select>
        </label>
        {provider && (
          <>
            {" "}
            <label>
              Model{" "}
              <select value={model} onChange={(e) => setModel(e.target.value)}>
                {models[provider].map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </label>{" "}
            <label>
              API key{" "}
              <input type="password" value={key} autoComplete="off" onChange={(e) => setKey(e.target.value)} />
            </label>
            <p>
              Emails, phone numbers and ID numbers are masked before text is sent. If the
              model fails, the built-in rules are used and the plan says so.
            </p>
          </>
        )}
        <p>
          <button disabled={busy || !docs.length} onClick={build}>
            {busy ? "Reading…" : "Build audit plan"}
          </button>
        </p>
        {error && <p role="alert">{error}</p>}
      </Panel>
      {plan && (
        <Panel title={"3. Proposed checks (" + plan.checks.length + ")"}>
          <p>
            Built with {plan.mode === "model" ? "AI" : "built-in rules"}
            {plan.fallback ? " because " + plan.fallback.toLowerCase() : ""}
            {plan.masked ? " · " + plan.masked + " personal identifiers masked" : ""}
            {plan.rejected ? " · " + plan.rejected + " invalid AI suggestions discarded" : ""}
          </p>
          {plan.checks.map((check) => (
            <article key={check.id}>
              <h3>{check.title}</h3>
              {check.citations.map((c, i) => (
                <blockquote key={i}>
                  “{c.quote}”
                  <br />
                  <small>
                    {c.file}, line {c.line}
                  </small>
                </blockquote>
              ))}
              <p>Needs: {check.needs.map((s) => systems[s]).join(" · ")}</p>
            </article>
          ))}
          {!plan.checks.length && <p>No supported checks were found in these documents.</p>}
          {plan.unmatched.length > 0 && (
            <p>
              {plan.unmatched.length} {plan.unmatched.length === 1 ? "line has" : "lines have"} no
              automated check and {plan.unmatched.length === 1 ? "stays" : "stay"} with the compliance team.
            </p>
          )}
          <p>{plan.review}</p>
          {onApprove && plan.checks.length > 0 && (
            <button disabled={busy} onClick={() => onApprove(plan, docs)}>Approve this plan</button>
          )}{" "}
          <button onClick={() => download(plan)}>Download plan (JSON)</button>
        </Panel>
      )}
    </>
  );
}
