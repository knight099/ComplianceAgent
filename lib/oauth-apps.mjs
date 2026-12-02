import { scopedQuery } from "./store.mjs";

// Latest app inventory per Entra tenant.
export async function latestOAuthApps(org) {
  const { rows } = await scopedQuery("evidence", org,
    `SELECT DISTINCT ON (observation->>'source') id, observation FROM collected_evidence
     WHERE organization_id=$1 AND observation->>'collector'='entra-oauth-apps/1'
     ORDER BY observation->>'source', observation->>'observed' DESC, received_at DESC`, [org]);
  return rows.map(({ id, observation }) => ({ id, ...observation.facts[0] }));
}
