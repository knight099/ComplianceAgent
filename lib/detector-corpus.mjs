// Generated golden corpus for the personal-data detectors (synthetic, deterministic).
// Positives are valid identifiers (correct checksums) embedded in realistic text, with and
// without context words. Negatives are the look-alikes that cause false positives in practice:
// SKUs, barcodes, invoice and order numbers, numeric primary keys, dates and amounts,
// Aadhaar-shaped numbers that fail Verhoeff, card-length numbers that fail Luhn, PAN-shaped
// codes with an invalid entity letter, and GSTIN-shaped codes with a wrong check character.
// Nothing here is real personal data.

const D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],
  [5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],
  [4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
const INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9];
const B36 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9) >>> 0) / 4294967296);
}
const pick = (r, a) => a[Math.floor(r() * a.length)];
const digits = (r, n, first = "0123456789") => pick(r, [...first]) + Array.from({ length: n - 1 }, () => Math.floor(r() * 10)).join("");
const letters = (r, n) => Array.from({ length: n }, () => String.fromCharCode(65 + Math.floor(r() * 26))).join("");

function verhoeffDigit(num) {
  let c = 0;
  [...num].reverse().forEach((ch, i) => (c = D[c][P[(i + 1) % 8][+ch]]));
  return String(INV[c]);
}
const verhoeffOk = (num) => { let c = 0; [...num].reverse().forEach((ch, i) => (c = D[c][P[i % 8][+ch]])); return c === 0; };
function luhnDigit(body) {
  let sum = 0;
  [...body].reverse().forEach((ch, i) => { let d = +ch; if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9; } sum += d; });
  return String((10 - (sum % 10)) % 10);
}
const luhnOk = (n) => { let s = 0; [...n].reverse().forEach((ch, i) => { let d = +ch; if (i % 2) { d *= 2; if (d > 9) d -= 9; } s += d; }); return s % 10 === 0; };
function gstinCheck(g14) {
  let sum = 0;
  for (let i = 0; i < 14; i++) { const p = B36.indexOf(g14[i]) * (i % 2 ? 2 : 1); sum += Math.floor(p / 36) + (p % 36); }
  return B36[(36 - (sum % 36)) % 36];
}

function ibanFor(country, bban) {
  const moved = (bban + country + "00").replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let r = 0;
  for (const ch of moved) r = (r * 10 + +ch) % 97;
  return country + String(98 - r).padStart(2, "0") + bban;
}
const alnum = (r, n) => Array.from({ length: n }, () => B36[Math.floor(r() * 36)]).join("");
const pad = (n) => String(n).padStart(2, "0");
const groups = (s, sep) => s.replace(/(\d{4})(?=\d)/g, "$1" + sep);
export const generators = {
  aadhaar: (r) => { const body = digits(r, 11, "23456789"); return groups(body + verhoeffDigit(body), pick(r, [" ", "", "-"])); },
  pan: (r) => letters(r, 3) + pick(r, [..."PCHFATBLJG"]) + letters(r, 1) + digits(r, 4) + letters(r, 1),
  gstin: (r) => { const g = String(1 + Math.floor(r() * 37)).padStart(2, "0") + letters(r, 3) + pick(r, [..."PCHFATBLJG"]) + letters(r, 1) + digits(r, 4) + letters(r, 1) + pick(r, [..."123456789"]) + "Z"; return g + gstinCheck(g); },
  card: (r) => { const body = pick(r, ["4", "51", "52", "53", "6"]) ; const b = body + digits(r, 15 - body.length); return groups(b + luhnDigit(b), pick(r, [" ", "", "-"])); },
  email: (r) => letters(r, 5).toLowerCase() + "." + letters(r, 4).toLowerCase() + "@" + pick(r, ["example.com", "mail.example.in", "corp.example.org"]),
  phone: (r) => pick(r, ["+91 ", "+91-", "0", ""]) + digits(r, 10, "6789"),
  ifsc: (r) => letters(r, 4) + "0" + (r() < 0.7 ? digits(r, 6) : alnum(r, 6)),
  iban: (r) => { const v = ibanFor(pick(r, ["GB", "DE", "FR", "NL"]), letters(r, 4) + digits(r, 14)); return r() < 0.5 ? v : v.replace(/(.{4})(?=.)/g, "$1 "); },
  // Birth dates and addresses are only counted with their naming word, so every positive has it.
  "date of birth": (r) => { const y = 1950 + Math.floor(r() * 55), m = 1 + Math.floor(r() * 12), d = 1 + Math.floor(r() * 28);
    return pick(r, [`${pad(d)}/${pad(m)}/${y}`, `${y}-${pad(m)}-${pad(d)}`, `${d} ${["Jan","Mar","Jun","Sep","Dec"][m % 5]} ${y}`]); },
  address: (r) => `${1 + Math.floor(r() * 300)} ${pick(r, ["MG Road", "Park Street", "Station Road", "Lake View"])}, ${pick(r, ["Bengaluru", "Pune", "Kolkata", "Chennai"])} ${digits(r, 6, "123456789")}`,
};
// Kinds that only exist with their naming word, and what each record carries with it.
const contextOnly = new Set(["date of birth", "address"]);

// Context words that name each identifier (what an auditor would accept as confirmation).
export const contextWords = {
  aadhaar: ["Aadhaar", "Aadhaar no", "UIDAI number", "aadhaar_number"],
  pan: ["PAN", "PAN no", "Permanent Account Number", "pan_card"],
  gstin: ["GSTIN", "GST no", "gstin"],
  card: ["card number", "credit card", "debit card", "Card"],
  email: ["email", "E-mail", "mail id"],
  phone: ["mobile", "phone", "contact no", "WhatsApp"],
  ifsc: ["IFSC", "IFSC code", "bank branch"],
  iban: ["IBAN", "SWIFT/IBAN"],
  "date of birth": ["DOB:", "Date of birth", "born on"],
  address: ["Address:", "Residence address", "Permanent address"],
};
const neutral = ["ref", "value", "id", "code", "data", "field", "note"];

// Look-alikes that must not be reported (or at least never as confirmed).
export const negatives = [
  ["sku", (r) => "SKU " + digits(r, 10, "123456789")],
  ["barcode", (r) => "barcode " + digits(r, 13, "123456789")],
  ["invoice", (r) => "Invoice INV-" + digits(r, 4, "2") + "-" + digits(r, 6)],
  ["order", (r) => "order #" + digits(r, 8, "123456789")],
  ["primary key", (r) => "id=" + digits(r, 12, "23456789")],
  ["aadhaar failing Verhoeff", (r) => { let n; do n = digits(r, 12, "23456789"); while (verhoeffOk(n)); return "ref " + groups(n, " "); }],
  ["card failing Luhn", (r) => { let n; do n = "4" + digits(r, 15); while (luhnOk(n)); return "number " + groups(n, " "); }],
  ["pan bad entity", (r) => "code " + letters(r, 3) + pick(r, [..."DEIKMNOQRSUVWXYZ"]) + letters(r, 1) + digits(r, 4) + letters(r, 1)],
  ["gstin bad check", (r) => { const g = String(1 + Math.floor(r() * 37)).padStart(2, "0") + letters(r, 3) + "P" + letters(r, 1) + digits(r, 4) + letters(r, 1) + "1Z"; const ok = gstinCheck(g); return "GSTIN " + g + B36[(B36.indexOf(ok) + 7) % 36]; }],
  ["date", (r) => "on " + (2000 + Math.floor(r() * 26)) + "-" + String(1 + Math.floor(r() * 12)).padStart(2, "0") + "-" + String(1 + Math.floor(r() * 28)).padStart(2, "0")],
  ["amount", (r) => "INR " + digits(r, 7, "123456789") + ".00"],
  ["version", (r) => "v" + Math.floor(r() * 9) + "." + Math.floor(r() * 30) + "." + Math.floor(r() * 99)],
  ["ifsc-shaped part number", (r) => "part " + letters(r, 4) + "0" + alnum(r, 6)],
  ["iban failing mod-97", (r) => { const v = ibanFor("GB", letters(r, 4) + digits(r, 14)); return "ref " + v.slice(0, 2) + String((+v.slice(2, 4) + 11) % 100).padStart(2, "0") + v.slice(4); }],
  ["date in a sentence", (r) => "Meeting on " + pad(1 + Math.floor(r() * 28)) + "/" + pad(1 + Math.floor(r() * 12)) + "/" + (1990 + Math.floor(r() * 30))],
  ["address without identifier", (r) => "Office address: " + (1 + Math.floor(r() * 99)) + " MG Road, Pune " + digits(r, 6, "123456789")],
];

// ~10,000 records: per identifier, positives with context, positives without, plus negatives.
export function buildCorpus({ seed = 20261201, perKind = 700, negativesPerKind = 220 } = {}) {
  const r = rng(seed);
  const records = [];
  for (const [kind, gen] of Object.entries(generators)) {
    for (let i = 0; i < perKind; i++) {
      const withContext = contextOnly.has(kind) || i % 2 === 0;
      const label = withContext ? pick(r, contextWords[kind]) : pick(r, neutral);
      const sep = /:$/.test(label) ? " " : pick(r, [": ", " ", " = ", ", "]);
      if (kind === "address") {
        // An address counts only next to a strong identifier: the PAN is the anchor.
        records.push({ text: `${label} ${gen(r)}, PAN ${generators.pan(r)}`, kinds: ["address", "pan"], context: true });
        continue;
      }
      records.push({ text: `${label}${sep}${gen(r)}`, kinds: [kind], context: withContext });
    }
  }
  for (const [name, gen] of negatives)
    for (let i = 0; i < negativesPerKind; i++) records.push({ text: gen(r), kinds: [], negative: name });
  return records;
}

// Scores predictions. `predict(text)` returns { kind: "high" | "medium" | "low" } for kinds found.
// Precision/recall "any" counts any tier; "high" counts confirmed matches only. High recall is
// measured on positives that carry context (the only ones that can be confirmed).
export function score(records, predict, kinds = Object.keys(generators)) {
  const out = {};
  const preds = records.map((rec) => predict(rec.text));
  for (const k of kinds) {
    let tpAny = 0, fpAny = 0, fnAny = 0, tpHigh = 0, fpHigh = 0, posCtx = 0;
    records.forEach((rec, i) => {
      const p = preds[i][k];
      const truth = rec.kinds.includes(k);
      if (truth && p) tpAny++;
      if (!truth && p) fpAny++;
      if (truth && !p) fnAny++;
      if (truth && rec.context && rec.kinds[0] === k) posCtx++;
      if (p === "high" && truth && !(rec.context && rec.kinds[0] === k)) return; // anchors are not measured for confirmation
      if (p === "high") truth ? tpHigh++ : fpHigh++;
    });
    const ratio = (a, b) => (a + b === 0 ? 1 : a / (a + b));
    out[k] = {
      precision: ratio(tpAny, fpAny), recall: ratio(tpAny, fnAny),
      highPrecision: ratio(tpHigh, fpHigh), highRecall: posCtx ? tpHigh / posCtx : 1,
      falsePositives: fpAny,
    };
  }
  return out;
}
