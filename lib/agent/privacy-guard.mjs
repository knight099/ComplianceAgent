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
  ["iban", /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}\b/g],
  ["card", /(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g, null, (m) => luhn(digits(m)) && digits(m).length >= 13],
  ["aadhaar", /(?<!\d)[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g, null, (m) => verhoeff(digits(m))],
  ["account number", /(?<![\w-])\d{12}(?![\w-])/g],
  ["pan", /\b[A-Z]{3}[PCHFATBLJG][A-Z]\d{4}[A-Z]\b/g],
  ["ssn", /(?<!\d)(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?!\d)/g],
  ["ip address", /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g],
  ["phone", /(?<![\w+])\+?\d[\d\s().-]{8,16}\d(?![\w])/g, null,
    (m) => { const n = digits(m).length; return n >= 10 && n <= 13 && !/^\d{4}-\d{2}-\d{2}/.test(m.trim()); }],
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
