// Which environment a location belongs to, from its path or name. Test fixtures, backups and
// archives are reported separately so they do not inflate the headline numbers. The same rules run
// on laptops (collectors/content_scan.py); shared cases in tests/fixtures/environment-vectors.json.
import { createHmac } from "node:crypto";

const word = (w) => `(?:^|[^a-z0-9])(?:${w})(?:[^a-z0-9]|$)`;
export const ENVIRONMENT_RULES = [
  ["test", word("tests?|testing|fixtures?|samples?|dummy|mocks?|fake|seeds?|staging|stage|dev|develop|qa|uat|sandbox|demo")],
  ["backup", word("backups?|bak|bkp|dumps?|snapshots?|copy of|.*_bak|.*_backup|.*\\.bak")],
  ["archive", word("archives?|archived|old|history|historical|legacy|retired|deprecated")],
];
const compiled = ENVIRONMENT_RULES.map(([env, rx]) => [env, new RegExp(rx, "i")]);

export function environmentOf(location) {
  // camelCase and separators become spaces, so "customerBackup2024" and "customer_backup" both match.
  const text = String(location ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_\-./\\]+/g, " ").toLowerCase();
  for (const [env, rx] of compiled) if (rx.test(text)) return env;
  return "production";
}

// Keyed fingerprint of a matched value: HMAC-SHA256 with a secret that stays in the customer
// network (COMPLYOS_VALUE_KEY on relays, value_key in laptop enrolment). A plain hash of an
// Aadhaar or card number can be reversed by trying every number; a keyed one cannot without the key.
export function normalizeValue(v) {
  return String(v).toLowerCase().replace(/[^a-z0-9@.]/g, "");
}
export function valueFingerprint(key, category, value) {
  return createHmac("sha256", key).update(category + ":" + normalizeValue(value)).digest("hex").slice(0, 32);
}
