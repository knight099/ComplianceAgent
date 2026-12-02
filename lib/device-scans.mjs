import { scopedQuery } from "./store.mjs";

// Latest endpoint data-discovery report per laptop for the caller's organization.
export async function latestDeviceScans(organization) {
  const { rows } = await scopedQuery(
    "evidence",
    organization,
    `SELECT DISTINCT ON (observation->>'source') id, observation, received_at
     FROM collected_evidence
     WHERE organization_id=$1 AND observation->>'collector'='content-scan/1'
     ORDER BY observation->>'source', observation->>'observed' DESC, received_at DESC`,
    [organization],
  );
  return rows.map(({ id, observation, received_at }) => {
    const scan = observation.facts?.[0] ?? {};
    return {
      receipt: id,
      device: observation.source,
      owner: typeof observation.owner === "string" ? observation.owner : null,
      observed: observation.observed,
      received_at,
      partial: Boolean(scan.partial),
      ocr: Boolean(scan.ocr),
      stats: scan.stats ?? {},
      totals: scan.totals ?? {},
      // Per category: high = validated and confirmed by nearby words; medium and low need review.
      confidence: scan.confidence ?? null,
      ruleset: scan.ruleset ?? null,
      distinct: scan.distinct ?? null,
      otherTotals: scan.other_totals ?? {},
      findings: (scan.findings ?? []).slice(0, 200),
    };
  });
}
