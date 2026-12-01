// Classifies data by what it contains. Used on the relay: values are checked locally and only
// categories, match ratios and the resulting class are reported.
import { detect, RULESET_VERSION } from "./agent/privacy-guard.mjs";
export { RULESET_VERSION };

export const format = "complyos.data-classification/v1";
export const levels = ["restricted", "personal", "financial", "none"];

// Column or file names that indicate a category even before looking at values.
const nameRules = [
  [/(^|_)(email|e_mail|mail_?id)($|_)/i, "email"],
  [/(^|_)(phone|mobile|msisdn|contact_no)($|_)/i, "phone"],
  [/aadhaa?r|uidai/i, "aadhaar"],
  [/(^|_)pan(_?no|_?number)?($|_)/i, "pan"],
  [/(^|_)(ssn|social_security)($|_)/i, "ssn"],
  [/(card_?(no|number|num)|(^|_)pan_?card|cc_?num)/i, "card"],
  [/(^|_)(iban|ifsc|account_?(no|number|num)|bank_?account)($|_)/i, "bank account"],
  [/(salary|ctc|compensation|payroll|wage)/i, "salary"],
  [/(^|_)(dob|date_?of_?birth|birth_?date)($|_)/i, "date of birth"],
  [/(^|_)(first|last|full|given|family|customer|employee|person|contact)_?name($|_)/i, "person name"],
  [/(^|_)(address|street|pincode|zip_?code|postal)($|_)/i, "address"],
  [/(passport|driving_?licen[cs]e|voter_?id)/i, "government ID"],
  [/(^|_)(gstin|gst_?no|gst_?number)($|_)/i, "gstin"],
  [/(diagnos|medical|health|disease|prescription)/i, "health"],
  [/(password|passwd|secret|api_?key|access_?token|private_?key)/i, "secret"],
];
export const contentMap = {
  email: "email", phone: "phone", aadhaar: "aadhaar", pan: "pan", ssn: "ssn", card: "card", iban: "bank account",
  "account number": "bank account", "private key": "secret", "aws key": "secret", token: "secret", "secret value": "secret",
  "connection secret": "secret", "bearer token": "secret", gstin: "gstin", ifsc: "bank account",
  "date of birth": "date of birth", address: "address",
};
const levelOf = {
  aadhaar: "restricted", pan: "restricted", ssn: "restricted", card: "restricted", health: "restricted", secret: "restricted",
  "government ID": "restricted", gstin: "financial", email: "personal", phone: "personal", "date of birth": "personal", "person name": "personal",
  address: "personal", "bank account": "financial", salary: "financial",
};

export function nameCategories(name) {
  return [...new Set(nameRules.filter(([rx]) => rx.test(name)).map(([, c]) => c))];
}

// Categories whose matches are checksum- or format-validated, so a single match is reliable.
// Rare values of these kinds are still sensitive data and are reported even below the thresholds.
export const strongCategories = new Set(["aadhaar", "pan", "card", "ssn", "secret", "gstin"]);

// Categories detected in sampled values, each with a confidence tier per value:
//   high   = validated (checksum or strict structure) and confirmed by context, for example the
//            column name says "aadhaar" or "pan";
//   medium = validated without context, or a pattern-only match with context;
//   low    = pattern only.
// Prevalence (enough matches to call the column a column of that kind) is reported separately
// from presence (at least one validated sensitive value, which is still sensitive data).
const rank = { low: 0, medium: 1, high: 2 };
export function contentCategories(values, { minMatches = 3, minRatio = 0.2, context = "" } = {}) {
  const counts = {}, tiers = {};
  let considered = 0;
  for (const v of values) {
    if (v === null || v === undefined || String(v).trim() === "") continue;
    considered++;
    const best = {};
    for (const [name, t] of Object.entries(detect(String(v).slice(0, 2000), { context }))) {
      const c = contentMap[name];
      if (!c) continue;
      const level = t.high ? "high" : t.medium ? "medium" : "low";
      if (!best[c] || rank[level] > rank[best[c]]) best[c] = level;
    }
    for (const [c, level] of Object.entries(best)) {
      counts[c] = (counts[c] ?? 0) + 1;
      (tiers[c] ??= { high: 0, medium: 0, low: 0 })[level]++;
    }
  }
  return Object.entries(counts)
    .map(([category, n]) => {
      const t = tiers[category];
      return { category, matches: n, sampled: considered, ratio: Math.round((n / considered) * 100) / 100,
        prevalent: n >= minMatches && n / considered >= minRatio,
        confidence: t, tier: t.high ? "high" : t.medium ? "medium" : "low" };
    })
    .filter((c) => c.prevalent || (strongCategories.has(c.category) && c.tier !== "low"));
}

// Volume: rows holding at least one identifier, estimated from a random sample.
// k of n sampled rows matched, out of N rows in the table. Returns the estimate and a 95% Wilson
// interval, narrowed by the finite-population correction; exact when the whole table was read.
// The unit is rows, not people: one person can appear in many rows.
export function estimateRows(k, n, N) {
  if (!n || !N) return { estimate: 0, low: 0, high: 0, exact: !N };
  if (n >= N) return { estimate: k, low: k, high: k, exact: true };
  const z = 1.96, p = k / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const fpc = Math.sqrt((N - n) / (N - 1));
  const half = ((z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom) * fpc;
  const clamp = (x) => Math.min(1, Math.max(0, x));
  return {
    estimate: Math.round(p * N),
    low: Math.max(k, Math.floor(clamp(center - half) * N)),
    high: Math.min(N - (n - k), Math.ceil(clamp(center + half) * N)),
    exact: false,
  };
}

export { formatRows } from "./format-rows.mjs";

export function levelFor(categories) {
  const ls = new Set(categories.map((c) => levelOf[c]).filter(Boolean));
  return levels.find((l) => ls.has(l)) ?? "none";
}
