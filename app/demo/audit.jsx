"use client";
import {useState} from "react";
import {controls, samples, draftPlan, databaseCheck, sharingCheck, laptopCheck} from "../../lib/demo-audit.mjs";
import styles from "./audit.module.css";

const labels = {database:"Live payroll evidence", sharing:"Synthetic SharePoint export", laptops:"Synthetic IT inventory"};
const exampleFiles = [
  {id:"Benefits contacts.txt", link:"anyone", content:"benefits@example.test or 202-555-0148"},
  {id:"Internal directory.txt", link:"organization", content:"team@example.test"}
];
const exampleDevices = [{id:"LT-101",encrypted:true},{id:"LT-102",encrypted:false},{id:"LT-103",encrypted:null}];

export default function Audit({model}) {
  const [docs,setDocs] = useState([]);
  const [plan,setPlan] = useState([]);
  const [selected,setSelected] = useState([]);
  const [results,setResults] = useState(null);
  const [method,setMethod] = useState("");
  const [notice,setNotice] = useState("");
  const [busy,setBusy] = useState(false);
  function replaceDocs(items) {
    setDocs(items); setPlan([]); setSelected([]); setResults(null); setMethod(""); setNotice("");
  }
  async function upload(files) {
    if (!files.length) return;
    if (files.length > 8 || files.some(f => !/\.(txt|md)$/i.test(f.name) || f.size > 65536)) {
      setNotice("Choose up to eight TXT or Markdown documents, each under 64 KiB."); return;
    }
    setBusy(true);
    try { replaceDocs(await Promise.all(files.map(async f => ({name:f.name,text:await f.text()})))); }
    catch { setNotice("Document could not be read."); }
    finally { setBusy(false); }
  }
  async function prepare() {
    const draft = draftPlan(docs);
    let ordered = draft;
    let mode = "Local rule-based plan";
    setBusy(true); setNotice("");
    if (model && draft.length) {
      try {
        const r = await fetch("/demo/plan",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(draft.map(x=>x.id))});
        if (!r.ok) throw Error();
        ordered = (await r.json()).map(id=>draft.find(x=>x.id===id));
        mode = "Model-prioritized plan";
      } catch { mode = "Local rule-based plan · model unavailable"; }
    }
    setMethod(mode); setPlan(ordered); setSelected([]); setResults(null); setBusy(false);
    if (!draft.length) setNotice("No supported controls matched. Review the document manually.");
  }
  async function run() {
    setBusy(true);
    const report = [];
    for (const {id,citations} of plan) {
      let evidence;
      if (!selected.includes(id)) evidence = ["Unknown · source omitted from this run"];
      else if (id === "database") {
        try { evidence = await databaseCheck(); } catch { evidence = ["Unknown · payroll evidence unavailable"]; }
      } else if (id === "sharing") evidence = sharingCheck(exampleFiles);
      else evidence = laptopCheck(exampleDevices);
      report.push({control:controls[id].title,source:labels[id],references:citations.map(c=>c.file + " L" + c.line),evidence});
    }
    setResults(report); setBusy(false);
  }
  function download() {
    const url = URL.createObjectURL(new Blob([JSON.stringify({format:"complyos.demo-audit/v1",generatedAt:new Date().toISOString(),method,results},null,2)],{type:"application/json"}));
    const link = document.createElement("a"); link.href=url; link.download="complyos-demo-report.json"; link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  return <main className={styles.workspace}>
    <header><strong>ComplyOS</strong><a href="/operations">Operations ↗</a></header>
    <h1>Organization audit</h1><p>Trace a policy clause from its source document to a check, a finding and a verified correction.</p>
    <fieldset disabled={busy}><legend>1 · Choose compliance documents</legend>
      <p>Choose TXT or Markdown files, or use the example SOP and privacy controls. Document text stays in this browser.</p>
      <input type="file" multiple accept=".txt,.md" aria-label="Compliance documents" onChange={e=>upload(Array.from(e.target.files))}/>
      <button onClick={()=>replaceDocs(samples)}>Use example documents</button>
      {docs.length>0 && <><ul>{docs.map((d,i)=><li key={i}>{d.name}</li>)}</ul><button onClick={prepare}>Generate audit plan</button></>}
    </fieldset>
    {notice && <p role="status">{notice}</p>}
    {plan.length>0 && <fieldset disabled={busy}><legend>2 · Review plan and authorize sources</legend>
      <p>{method}. Select the evidence sources to include in this rehearsal.</p>
      {plan.map(({id,citations})=><article key={id}><h3>{controls[id].title}</h3>
        <details><summary>{citations.length} document reference(s)</summary>{citations.map((c,i)=><p key={i}>{c.file} · line {c.line} — {c.quote}</p>)}</details>
        <p>{controls[id].request}</p><label><input type="checkbox" checked={selected.includes(id)} onChange={()=>{setResults(null);setSelected(selected.includes(id)?selected.filter(x=>x!==id):[...selected,id]);}}/> {labels[id]}</label>
      </article>)}
      <button onClick={run} disabled={!selected.length}>Approve scope and run checks</button>
    </fieldset>}
    {results && <section aria-label="Audit report"><h2>3 · Audit report</h2>
      {results.map(r=><article key={r.control}><h3>{r.control}</h3><small>{r.source}</small><ul>{r.evidence.map(item=><li key={item}>{item}</li>)}</ul></article>)}
      <button onClick={download}>Download report</button> <a href="/operations">Open Operations to remediate payroll access →</a>
    </section>}
  </main>;
}
