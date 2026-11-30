// Policy-to-checklist agent.
// Reads company SOPs and regulatory extracts and proposes audit checks, each citing the
// exact document line it comes from. A model may propose the plan, but it can only pick
// checks from the fixed catalog below, every citation is re-read from the source
// document, and a person must approve the plan before any collection runs.

export const catalog = {
  database: {
    title: "People who have left can no longer read payroll or other sensitive database tables",
    needs: ["hr", "pg"],
    hint: "Removing database or payroll access when an employee leaves or changes role",
    pattern: /postgres|database|payroll|offboarding/i,
  },
  identity: {
    title: "People who have left lose their directory, cloud and code access",
    needs: ["hr", "entra", "aws", "github", "iga"],
    hint: "Disabling Entra ID / Active Directory accounts, AWS IAM, GitHub or Saviynt-managed access for leavers, and checking approved exceptions",
    pattern: /entra|active directory|aws iam|github|saviynt/i,
  },
  sharing: {
    title: "Files with personal data are not shared publicly",
    needs: ["files"],
    hint: "Public or anonymous sharing links on SharePoint, OneDrive or Microsoft 365 files containing personal data",
    pattern: /sharepoint|onedrive|microsoft 365|shar(e|ing).*file|public link/i,
  },
  laptops: {
    title: "Company laptops are encrypted",
    needs: ["devices"],
    hint: "Full-disk or device encryption (BitLocker, FileVault, Intune) on issued laptops",
    pattern: /laptop|intune|device encryption|bitlocker|filevault/i,
  },
};

import { callForJson } from "./agent/structured.mjs";

const planSchema = {
  type: "object",
  required: ["checks"],
  properties: {
    checks: {
      type: "array",
      maxItems: 20,
      items: {
        type: "object",
        required: ["id", "refs"],
        properties: {
          id: { type: "string", maxLength: 40 },
          refs: { type: "array", maxItems: 50, items: { type: "integer" } },
        },
      },
    },
  },
};

export const limits = { documents: 8, characters: 60000, lineLength: 600 };

export function validateDocuments(docs) {
  if (
    !Array.isArray(docs) ||
    !docs.length ||
    docs.length > limits.documents ||
    !docs.every(
      (d) =>
        d &&
        typeof d.name === "string" &&
        d.name.length > 0 &&
        d.name.length <= 240 &&
        typeof d.text === "string",
    ) ||
    docs.reduce((n, d) => n + d.text.length, 0) > limits.characters
  )
    throw Error("Supply 1 to 8 documents with at most 60,000 characters in total");
  return docs;
}

function lines(docs) {
  return docs.flatMap((doc) =>
    doc.text.split(/\r?\n/).flatMap((text, i) =>
      text.trim() ? [{ file: doc.name, line: i + 1, quote: text.trim() }] : [],
    ),
  );
}

// Personal identifiers are masked before any text leaves the installation.
const masks = [
  [/\b[\w.+-]+@[\w-]+(\.[\w-]+)+\b/g, "[email]"],
  [/\b[A-Z]{5}\d{4}[A-Z]\b/g, "[pan]"],
  [/\b\d{4}\s?\d{4}\s?\d{4}\b/g, "[id-number]"],
  [/\+?\d[\d\s().-]{8,}\d/g, "[phone]", (m) => m.replace(/\D/g, "").length >= 10],
  [/\b(?:sk|pk|ghp|xox[bp])[-_][A-Za-z0-9_-]{10,}\b/g, "[secret]"],
];
export function screen(text) {
  let count = 0;
  let out = text;
  for (const [pattern, label, keep = () => true] of masks)
    out = out.replace(pattern, (m) => (keep(m) ? (count++, label) : m));
  return { text: out.slice(0, limits.lineLength), masked: count };
}

export function rulePlan(docs) {
  const all = lines(docs);
  return Object.entries(catalog).flatMap(([id, control]) => {
    const citations = all.filter((l) => control.pattern.test(l.quote));
    return citations.length ? [{ id, citations }] : [];
  });
}

export function modelRequest(docs) {
  validateDocuments(docs);
  let masked = 0;
  const numbered = lines(docs).map((l, index) => {
    const s = screen(l.quote);
    masked += s.masked;
    return { ref: index + 1, file: l.file, line: l.line, text: s.text };
  });
  const system = [
    "You turn company policies into an audit checklist.",
    "You may only use these check IDs:",
    ...Object.entries(catalog).map(([id, c]) => `- ${id}: ${c.hint}`),
    "For each check that at least one policy line requires, list the refs of the lines that require it.",
    "Do not invent checks. Ignore lines that no listed check can test.",
    'Reply with JSON only: {"checks":[{"id":"<check id>","refs":[<ref numbers>]}]}',
  ].join("\n");
  const user = numbered.map((l) => `${l.ref}. [${l.file} line ${l.line}] ${l.text}`).join("\n");
  return {
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    numbered,
    masked,
  };
}

// Accept only catalog IDs and refs that exist. Quotes come from the documents, not the model.
export function parseModelPlan(content, docs) {
  const all = lines(docs);
  const parsed =
    typeof content === "string"
      ? JSON.parse(content.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim())
      : content;
  const rows = Array.isArray(parsed) ? parsed : parsed?.checks;
  if (!Array.isArray(rows)) throw Error("Model plan has no checks");
  const plan = new Map();
  let rejected = 0;
  for (const row of rows) {
    if (!row || !Object.hasOwn(catalog, row.id) || !Array.isArray(row.refs)) {
      rejected++;
      continue;
    }
    for (const ref of row.refs) {
      const citation = Number.isInteger(ref) ? all[ref - 1] : undefined;
      if (!citation) {
        rejected++;
        continue;
      }
      const entry = plan.get(row.id) ?? { id: row.id, citations: [] };
      if (!entry.citations.includes(citation)) entry.citations.push(citation);
      plan.set(row.id, entry);
    }
  }
  return { plan: [...plan.values()].filter((p) => p.citations.length), rejected };
}

export function describePlan(plan, docs, mode, extra = {}) {
  const cited = new Set(
    plan.flatMap((p) => p.citations.map((c) => c.file + "\u0000" + c.line)),
  );
  return {
    mode,
    documents: docs.map((d) => d.name),
    checks: plan.map((p) => ({ ...p, title: catalog[p.id].title, needs: catalog[p.id].needs })),
    unmatched: lines(docs)
      .filter((l) => !cited.has(l.file + "\u0000" + l.line))
      .map(({ file, line }) => ({ file, line })),
    review: "A person must approve this plan before any evidence is collected.",
    ...extra,
  };
}

// Runs the model when a connection is supplied, otherwise or on any failure the keyword rules.
export async function planAudit(docs, model, send = fetch, options = {}) {
  validateDocuments(docs);
  if (!model) return describePlan(rulePlan(docs), docs, "rules");
  const request = modelRequest(docs);
  const started = Date.now();
  try {
    const reply = await callForJson(model, request.messages, planSchema, { send, timeoutMs: 45000, ...options });
    const { plan, rejected } = parseModelPlan(reply.value, docs);
    return describePlan(plan, docs, "model", {
      rejected,
      modelCalls: reply.calls,
      attempts: reply.attempts,
      masked: request.masked + (reply.masked ?? 0),
      repaired: reply.repaired,
      latencyMs: Date.now() - started,
    });
  } catch (error) {
    return describePlan(rulePlan(docs), docs, "rules", {
      masked: request.masked,
      modelCalls: error.calls ?? (error.attempts ? 1 : 0),
      attempts: error.attempts ?? 0,
      latencyMs: Date.now() - started,
      fallback:
        error.code === "disabled"
          ? "AI is turned off"
          : /^Model endpoint returned HTTP \d{3}$/.test(error.message) || error.code === "circuit_open" || error.code === "timeout"
            ? error.message
            : "The model reply could not be used",
    });
  }
}
