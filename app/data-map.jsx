"use client";
import { formatRows } from "../lib/format-rows.mjs";
import { useEffect, useState } from "react";
import { Panel } from "./ui/workspace";

const tone = { restricted: "critical", personal: "warning", financial: "warning", none: "passing" };

export default function DataMap() {
  const [data, setData] = useState(null);
  useEffect(() => {
    fetch("/api/v1/classifications").then((r) => (r.ok ? r.json() : [])).then(setData).catch(() => setData([]));
  }, []);
  return (
    <Panel title="Data map">
      <p>Where sensitive data lives, found by checking column names and sampled values on the relay. Only categories and match ratios are sent here. <strong>Confirmed</strong> means a value passed its checksum or structure check and the column name or nearby words say what it is; everything else is a candidate for a person to review.</p>
      {!data ? <p>Loading…</p> : !data.length ? <p>No classification yet. Run relay/classify-postgres.mjs or relay/m365-classify.mjs with --upload.</p> : data.map((r) => (
        <details key={r.id} open={r.unreviewedSensitive.length > 0}>
          <summary>
            {r.system === "postgres" ? "Database" : "Microsoft 365"} {r.source} ·{" "}
            <span data-tone="critical">{r.counts.restricted} restricted</span> · <span data-tone="warning">{r.counts.personal} personal</span> ·{" "}
            <span data-tone="warning">{r.counts.financial} financial</span> · checked {new Date(r.observedAt).toLocaleString()}
            {!r.coverage.complete && <> · <span data-tone="warning">partial</span></>}
            {r.system === "postgres" && <> · {r.confirmed} confirmed, {r.needsReview} to review</>}
          </summary>
          {r.unreviewedSensitive.length > 0 && (
            <p data-tone="critical">
              {r.unreviewedSensitive.length} sensitive {r.unreviewedSensitive.length === 1 ? "table has" : "tables have"} no access review policy: {r.unreviewedSensitive.join(", ")}.
              Add {r.unreviewedSensitive.length === 1 ? "it" : "them"} to the access policy so ComplyOS checks who can read {r.unreviewedSensitive.length === 1 ? "it" : "them"}.
            </p>
          )}
          <table>
            <thead><tr><th>{r.system === "postgres" ? "Table" : "Library"}</th><th>Class</th><th>Contains</th>{r.system === "postgres" && <th>Rows with identifiers (confirmed)</th>}<th>{r.system === "postgres" ? "Access reviewed" : "Files checked"}</th></tr></thead>
            <tbody>
              {r.entries.map((e) => (
                <tr key={e.location}>
                  <td>{e.location}</td>
                  <td data-tone={tone[e.level]}>{e.level}</td>
                  <td>{e.kind === "table"
                    ? e.columns.map((c) => c.name + " (" + c.categories.map((x) => x.category + (x.ratio ? " " + Math.round(x.ratio * 100) + "%" : "") +
                        (x.tier ? " · " + (x.tier === "high" ? "confirmed" : "needs review") : "")).join(", ") + ")").join("; ")
                    : Object.entries(e.filesWith).map(([k, v]) => k + " in " + v + " files").join(", ")}</td>
                  {r.system === "postgres" && <td>{e.volume ? formatRows(e.volume.confirmed) + (e.volume.candidates.estimate > e.volume.confirmed.estimate ? "; " + formatRows(e.volume.candidates) + " incl. candidates" : "") : "-"}</td>}
                  <td>{e.kind === "table" ? (e.reviewed ? "Yes" : <span data-tone="critical">No</span>) : e.inspected + " of " + e.files}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ))}
    </Panel>
  );
}
