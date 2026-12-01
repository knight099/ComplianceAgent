"use client";
import { formatRows } from "../lib/format-rows.mjs";
import { useEffect, useState } from "react";
import { Panel } from "./ui/workspace";
import DataSuggestions from "./data-suggestions";

const tone = { restricted: "critical", personal: "warning", financial: "warning", none: "passing" };

export default function DataMap() {
  const [data, setData] = useState(null);
  const [buckets, setBuckets] = useState([]);
  useEffect(() => {
    fetch("/api/v1/classifications").then((r) => (r.ok ? r.json() : [])).then(setData).catch(() => setData([]));
    fetch("/api/v1/leaver-access").then((r) => (r.ok ? r.json() : [])).then((reports) =>
      setBuckets(reports.filter((x) => x.system === "aws" && x.report?.storage).map((x) => ({ source: x.source, storage: x.report.storage })))).catch(() => {});
  }, []);
  return (
    <Panel title="Data map">
      <p>Where sensitive data lives, found by checking column names and sampled values on the relay. Only categories and match ratios are sent here. <strong>Confirmed</strong> means a value passed its checksum or structure check and the column name or nearby words say what it is; everything else is a candidate for a person to review.</p>
      {!data ? <p>Loading…</p> : !data.length ? <p>No classification yet. Run relay/classify-postgres.mjs or relay/m365-classify.mjs with --upload.</p> : data.map((r) => (
        <details key={r.id} open={r.unreviewedSensitive.length > 0}>
          <summary>
            {r.system === "m365" ? "Microsoft 365" : r.system === "mysql" ? "MySQL" : r.system === "sqlserver" ? "SQL Server" : r.system === "snowflake" ? "Snowflake" : "PostgreSQL"} {r.source} ·{" "}
            <span data-tone="critical">{r.counts.restricted} restricted</span> · <span data-tone="warning">{r.counts.personal} personal</span> ·{" "}
            <span data-tone="warning">{r.counts.financial} financial</span> · checked {new Date(r.observedAt).toLocaleString()}
            {!r.coverage.complete && <> · <span data-tone="warning">partial</span></>}
            {r.system !== "m365" && <> · {r.confirmed} confirmed, {r.needsReview} to review</>}
            {r.byEnvironment && (r.byEnvironment.test + r.byEnvironment.backup + r.byEnvironment.archive > 0) &&
              <> · not counted: {["test", "backup", "archive"].filter((x) => r.byEnvironment[x]).map((x) => r.byEnvironment[x] + " " + x).join(", ")}</>}
          </summary>
          {r.protection?.connection && (
            <p data-tone={r.protection.connection.tls ? "passing" : "warning"}>
              Connection to the database: {r.protection.connection.tls ? "encrypted (TLS)" : r.protection.connection.tls === false ? "not encrypted" : "unknown"}
              {r.protection.connection.serverSsl ? " · server ssl=" + r.protection.connection.serverSsl : ""}
            </p>
          )}
          {r.unreviewedSensitive.length > 0 && (
            <p data-tone="critical">
              {r.unreviewedSensitive.length} sensitive {r.unreviewedSensitive.length === 1 ? "table has" : "tables have"} no access review policy: {r.unreviewedSensitive.join(", ")}.
              Add {r.unreviewedSensitive.length === 1 ? "it" : "them"} to the access policy so ComplyOS checks who can read {r.unreviewedSensitive.length === 1 ? "it" : "them"}.
            </p>
          )}
          <table>
            <thead><tr><th>{r.system !== "m365" ? "Table" : "Library"}</th><th>Class</th><th>Contains</th>{r.system !== "m365" && <th>Rows with identifiers (confirmed)</th>}{r.system !== "m365" && <th>Protection</th>}<th>{r.system !== "m365" ? "Access reviewed" : "Files checked"}</th></tr></thead>
            <tbody>
              {r.entries.map((e) => (
                <tr key={e.location}>
                  <td>{e.location}{e.environment && e.environment !== "production" ? <><br /><small>{e.environment}</small></> : null}</td>
                  <td data-tone={tone[e.level]}>{e.level}</td>
                  <td>{e.kind === "table"
                    ? e.columns.map((c) => c.name + " (" + c.categories.map((x) => x.category + (x.ratio ? " " + Math.round(x.ratio * 100) + "%" : "") +
                        (x.tier ? " · " + (x.tier === "high" ? "confirmed" : "needs review") : "")).join(", ") + ")").join("; ")
                    : Object.entries(e.filesWith).map(([k, v]) => k + " in " + v + " files").join(", ")}</td>
                  {r.system !== "m365" && <td>{e.volume ? formatRows(e.volume.confirmed) + (e.volume.candidates.estimate > e.volume.confirmed.estimate ? "; " + formatRows(e.volume.candidates) + " incl. candidates" : "") : "-"}</td>}
                  {r.system !== "m365" && <td>{protectionText(e.protection)}</td>}
                  <td>{e.kind === "table" ? (e.reviewed === null ? "n/a" : e.reviewed ? "Yes" : <span data-tone="critical">No</span>) : e.inspected + " of " + e.files}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {r.system !== "m365" && <DataSuggestions source={r.source} />}
        </details>
      ))}
      {buckets.map((b) => (
        <details key={b.source} open={b.storage.some((x) => x.encryption === "none" || x.publicAccessBlocked === false)}>
          <summary>{b.source} · {b.storage.length} S3 buckets · {b.storage.filter((x) => x.encryption === "none").length} without default encryption · {b.storage.filter((x) => x.publicAccessBlocked === false).length} without a full public access block</summary>
          <table>
            <thead><tr><th>Bucket</th><th>Default encryption</th><th>Public access block</th></tr></thead>
            <tbody>
              {b.storage.map((x) => (
                <tr key={x.bucket}>
                  <td>{x.bucket}</td>
                  <td data-tone={x.encryption === "none" ? "critical" : x.encryption === "unknown" ? "unknown" : "passing"}>{x.encryption}</td>
                  <td data-tone={x.publicAccessBlocked === false ? "warning" : x.publicAccessBlocked ? "passing" : "unknown"}>{x.publicAccessBlocked === null ? "unknown" : x.publicAccessBlocked ? "all four settings on" : "not fully blocked"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ))}
    </Panel>
  );
}

// Protection beside content: what keeps the sensitive columns from being read in clear.
function protectionText(p) {
  if (!p) return "-";
  const parts = [
    p.rowSecurity && "row-level security",
    p.maskedColumns.length && "masked: " + p.maskedColumns.join(", "),
    p.columnGrants.length && "column grants: " + p.columnGrants.join(", "),
    p.binaryColumns.length && "binary (likely encrypted): " + p.binaryColumns.join(", "),
  ].filter(Boolean);
  return (
    <>
      {parts.join("; ") || null}
      {p.unprotectedColumns.length ? <>{parts.length ? <br /> : null}<span data-tone="critical">In clear: {p.unprotectedColumns.join(", ")}</span></> : null}
      {!parts.length && !p.unprotectedColumns.length ? "-" : null}
    </>
  );
}
