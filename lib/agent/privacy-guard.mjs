// The last line of defence before any text reaches a language model.
// callModel() runs every outgoing message through maskPersonalData(), so no AI feature
// can send personal data or secrets, whether it came from SQL evidence, AWS, GitHub,
// a laptop scan, a policy document or a person typing.
//
// It masks: email addresses, phone numbers, Aadhaar (checksum), PAN, GSTIN (checksum), payment cards (Luhn),
// US SSN, IBAN, 12-digit account numbers, IP addresses, private keys, AWS keys, GitHub,
// Slack and JWT tokens, bearer tokens, passwords in connection strings and key=value
// secrets, plus any organization-specific terms (for example employee names) listed in
// the file named by AI_REDACT_TERMS_FILE, one per line.

const D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],
  [5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],
  [4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
const digits = (s) => s.replace(/\D/g, "");
export function verhoeff(n) {
  let c = 0;
  [...n].reverse().forEach((ch, i) => (c = D[c][P[i % 8][+ch]]));
  return c === 0;
}
// GSTIN (India): state code, PAN, entity number, "Z", and a base-36 check character.
const B36 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
export function gstin(g) {
  if (!/^(0[1-9]|[1-3]\d|97|99)[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = B36.indexOf(g[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return B36[(36 - (sum % 36)) % 36] === g[14];
}
// IBAN: move the first four characters to the end, letters become 10..35, the number mod 97 is 1.
export function ibanOk(m) {
  const v = m.replace(/\s/g, "");
  if (v.length < 15 || v.length > 34) return false;
  const moved = (v.slice(4) + v.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let r = 0;
  for (const ch of moved) r = (r * 10 + +ch) % 97;
  return r === 1;
}
// A calendar date that could be a birth date (year 1900 to 10 years ago).
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
export function birthDateOk(text) {
  let y, mo, d, g;
  if ((g = text.match(/(\d{4})-(\d{1,2})-(\d{1,2})$/))) [y, mo, d] = [+g[1], +g[2], +g[3]];
  else if ((g = text.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) [d, mo, y] = [+g[1], +g[2], +g[3]];
  else if ((g = text.match(/(\d{1,2})\s+([A-Za-z]{3})[a-z]*,?\s+(\d{4})$/))) [d, mo, y] = [+g[1], MONTHS[g[2].toLowerCase()], +g[3]];
  else return false;
  const date = new Date(Date.UTC(y, mo - 1, d));
  return !!mo && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d && y >= 1900 && y <= new Date().getUTCFullYear() - 10;
}
const DATE = String.raw`(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*,?\s+\d{4})`;

export function luhn(n) {
  let sum = 0;
  [...n].reverse().forEach((ch, i) => {
    let d = +ch;
    if (i % 2) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  });
  return sum % 10 === 0;
}

// Order matters: secrets and long numbers first, phone numbers last.
const rules = [
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g],
  ["connection secret", /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, (m, scheme) => scheme + "[secret]@"],
  ["token", /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,}|sk-[A-Za-z0-9_-]{16,})\b/g],
  ["aws key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ["bearer token", /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, (m, p) => p + "[secret]"],
  ["secret value", /\b((?:api[_-]?key|secret|passw(?:or)?d|pwd|access[_-]?token|client[_-]?secret|auth[_-]?token)\b["']?\s*[:=]\s*["']?)[^\s"',;]{4,}/gi, (m, p) => p + "[secret]"],
  ["email", /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}\b/g],
  ["gstin", /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g, null, (m) => gstin(m)],
  ["iban", /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,3})?\b/g, null, (m) => ibanOk(m)],
  // IFSC: four letters (bank), "0", six letters or digits (branch).
  ["ifsc", /\b[A-Z]{4}0[A-Z0-9]{6}\b/g],
  // A birth date only where the text says so ("DOB", "date of birth", "born on"); other dates are not personal data.
  ["date of birth", new RegExp(String.raw`\b((?:d\.?o\.?b\.?|date of birth|birth ?date|born on)\b[\s:=,-]{0,4})` + DATE, "gi"),
    (m, p) => p + "[date of birth]", (m) => birthDateOk(m)],
  ["card", /(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g, null, (m) => luhn(digits(m)) && digits(m).length >= 13],
  // Not part of a longer grouped number (the last 12 digits of "4111 1111 1111 1111" are not an Aadhaar).
  ["aadhaar", /(?<!\d)(?<!\d[\s-])[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}(?![\s-]?\d)/g, null, (m) => verhoeff(digits(m))],
  ["account number", /(?<![\w-])\d{12}(?![\w-])/g],
  ["pan", /\b[A-Z]{3}[PCHFATBLJG][A-Z]\d{4}[A-Z]\b/g],
  ["ssn", /(?<!\d)(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?!\d)/g],
  ["ip address", /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g],
  ["phone", /(?<![\w+])\+?\d[\d\s().-]{8,16}\d(?![\w])/g, null,
    (m) => { const n = digits(m).length; return n >= 10 && n <= 13 && !/^\d{4}-\d{2}-\d{2}/.test(m.trim()); }],
  // An address: an address word followed, on the same line, by an Indian PIN code.
  ["address", /\b(?:address|addr|residing at|residence|permanent address)\b[^\n]{3,100}?(?<!\d)[1-9]\d{5}(?!\d)/gi],
];

let cachedTerms;
function organizationTerms(env) {
  const file = env.AI_REDACT_TERMS_FILE;
  if (!file) return [];
  if (cachedTerms?.file === file) return cachedTerms.terms;
  // Loaded at run time so this module can also be bundled where no file system exists.
  const fs = globalThis.process?.getBuiltinModule?.("node:fs");
  if (!fs) throw Error("AI_REDACT_TERMS_FILE needs a server runtime");
  const terms = fs.readFileSync(file, "utf8").split(/\r?\n/).map((t) => t.trim()).filter((t) => t.length >= 3);
  cachedTerms = { file, terms };
  return terms;
}
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---------- Detection with confidence tiers (data discovery) ----------
// Detection ruleset version: stamped on every classification and laptop scan so a result can
// be reproduced later. Change it whenever a pattern, validator or context word changes.
export const RULESET_VERSION = "2026.12.3";

// Validated: a checksum or a strict structure (Verhoeff, Luhn, GSTIN mod-36, PAN entity letter,
// e-mail syntax, SSN ranges). Self-evident: the pattern itself names what it is (key headers,
// token prefixes, "password="). Everything else is pattern-only.
const VALIDATED = new Set(["aadhaar", "card", "gstin", "pan", "ssn", "email", "iban", "ifsc", "date of birth"]);
// The match itself contains the word that names it (but is not validated): "address ... 560001".
const NAMED_BY_MATCH = new Set(["address", "date of birth"]);
// Reported by discovery only next to a strong identifier in the same text (brief: names and
// addresses alone are too noisy to count).
const NEEDS_ANCHOR = new Set(["address"]);
const ANCHORS = ["aadhaar", "pan", "card", "gstin", "ssn", "iban", "ifsc", "email"];
const SELF_EVIDENT = new Set(["private key", "connection secret", "token", "aws key", "bearer token", "secret value"]);
// Words that, near a match (or in the column name), say what the value is.
export const CONTEXT = {
  aadhaar: /aadhaa?r|uidai|\buid\b|\baadhar/i,
  pan: /\bpan\b|permanent account|income ?tax/i,
  gstin: /gstin|\bgst\b|goods and services/i,
  card: /\bcard|credit|debit|\bcc\b|visa|master ?card|rupay|amex/i,
  iban: /\biban\b|swift|\bbic\b/i,
  ssn: /\bssn\b|social security/i,
  email: /e-?mail|\bmail/i,
  phone: /phone|mobile|\bmob\b|contact|whats ?app|\btel\b|\bcall\b/i,
  "account number": /account|\ba\/c\b|\bacct|\bifsc|bank/i,
  ifsc: /\bifsc|bank|branch|neft|rtgs|imps/i,
  "ip address": /\bip\b|address|host|server/i,
};
const WINDOW = 60;

// Finds personal data and secrets in text and grades each match:
//   high   = validated (or self-evident) and confirmed by context;
//   medium = validated without context, or pattern-only with context;
//   low    = pattern only.
// `context` is extra text known to describe the value, such as a database column name.
// Returns { category: { count, high, medium, low } }. Values are never returned.
// Column and field names use separators and camelCase ("pan_no", "panNumber"): split them into words.
const words = (s) => String(s).replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_\-.]+/g, " ");

// Detection is stricter than masking for phone numbers: masking hides anything phone-like before
// a model sees it, while discovery counts only Indian mobiles (6-9 then 9 digits, optional +91/0)
// and international numbers written with "+".
export function phoneShape(m) {
  const t = m.trim(), d = digits(t);
  if (t.startsWith("+")) return d.length >= 10 && d.length <= 13 && (!t.startsWith("+91") || /^91[6-9]\d{9}$/.test(d));
  return /^[6-9]\d{9}$/.test(d) || /^0[6-9]\d{9}$/.test(d) || /^91[6-9]\d{9}$/.test(d);
}
const DETECT_ONLY = { phone: phoneShape };

export function detect(text, { context = "" } = {}) {
  let work = String(text);
  context = words(context);
  const out = {};
  for (const [name, rx, , keep] of rules) {
    work = work.replace(rx, (...args) => {
      const m = args[0];
      if (keep && !keep(m)) return m;
      if (DETECT_ONLY[name] && !DETECT_ONLY[name](m)) return m;
      const whole = args[args.length - 1], offset = args[args.length - 2];
      const near = words(whole.slice(Math.max(0, offset - WINDOW), offset) + " " + whole.slice(offset + m.length, offset + m.length + WINDOW));
      const self = SELF_EVIDENT.has(name);
      const ctx = self || NAMED_BY_MATCH.has(name) || !!CONTEXT[name]?.test(near) || !!CONTEXT[name]?.test(context);
      const valid = self || VALIDATED.has(name);
      const tier = valid && ctx ? "high" : valid || ctx ? "medium" : "low";
      const c = (out[name] ??= { count: 0, high: 0, medium: 0, low: 0 });
      c.count++;
      c[tier]++;
      return "\u00a7".repeat(m.length); // keep positions; the same digits are not matched twice
    });
  }
  if (!ANCHORS.some((a) => out[a])) for (const n of NEEDS_ANCHOR) delete out[n];
  return out;
}

export function maskPersonalData(text, { identifiers = [], env = process.env } = {}) {
  let out = String(text);
  const found = {};
  const count = (k) => (found[k] = (found[k] ?? 0) + 1);
  const terms = [...identifiers, ...organizationTerms(env)].filter((t) => typeof t === "string" && t.length >= 3);
  // Longest first so "jordan.lee" is replaced before "jordan".
  for (const term of [...new Set(terms)].sort((a, b) => b.length - a.length)) {
    const rx = new RegExp("(?<![\\w])" + escape(term) + "(?![\\w])", "gi");
    out = out.replace(rx, () => (count("identifier"), "[identifier]"));
  }
  for (const [name, rx, replace, keep] of rules)
    out = out.replace(rx, (...args) => {
      const m = args[0];
      if (keep && !keep(m)) return m;
      count(name);
      return replace ? replace(...args) : "[" + name + "]";
    });
  return { text: out, masked: Object.values(found).reduce((a, b) => a + b, 0), categories: found };
}

// Masks every string in a neutral model request (message text and tool-call arguments).
export function guardMessages(messages, options) {
  let masked = 0;
  const categories = {};
  const clean = (value) => {
    if (typeof value === "string") {
      const r = maskPersonalData(value, options);
      masked += r.masked;
      for (const [k, v] of Object.entries(r.categories)) categories[k] = (categories[k] ?? 0) + v;
      return r.text;
    }
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v)]));
    return value;
  };
  const guarded = messages.map((m) => ({
    ...m,
    content: clean(m.content),
    ...(m.toolCalls ? { toolCalls: m.toolCalls.map((c) => ({ ...c, arguments: clean(c.arguments) })) } : {}),
  }));
  return { messages: guarded, masked, categories };
}
