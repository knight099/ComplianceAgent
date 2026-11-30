// Strict JSON output handling for model replies: extract, validate against a small
// schema, and give the model one chance to repair an invalid reply.
import { callModel } from "./model-client.mjs";

export function extractJson(text) {
  const s = String(text ?? "").trim();
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : s;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.search(/[[{]/);
    const end = Math.max(candidate.lastIndexOf("}"), candidate.lastIndexOf("]"));
    if (start >= 0 && end > start) return JSON.parse(candidate.slice(start, end + 1));
    throw Error("Reply is not JSON");
  }
}

// Supports the subset of JSON Schema the agents use.
export function validate(schema, value, path = "$") {
  const errors = [];
  const fail = (m) => errors.push(path + " " + m);
  const t = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
  const want = schema.type === "integer" ? "number" : schema.type;
  if (want && t !== want) return [path + " must be " + schema.type];
  if (schema.type === "integer" && !Number.isInteger(value)) fail("must be an integer");
  if (schema.enum && !schema.enum.includes(value)) fail("must be one of " + schema.enum.join(", "));
  if (t === "string" && schema.maxLength && value.length > schema.maxLength) fail("is too long");
  if (t === "array") {
    if (schema.maxItems !== undefined && value.length > schema.maxItems) fail("has too many items");
    if (schema.items) value.forEach((v, i) => errors.push(...validate(schema.items, v, path + "[" + i + "]")));
  }
  if (t === "object") {
    for (const key of schema.required ?? []) if (!(key in value)) fail("is missing " + key);
    for (const [key, sub] of Object.entries(schema.properties ?? {}))
      if (key in value) errors.push(...validate(sub, value[key], path + "." + key));
    if (schema.additionalProperties === false)
      for (const key of Object.keys(value))
        if (!schema.properties?.[key]) fail("has unexpected field " + key);
  }
  return errors;
}

// Calls the model for a JSON answer; on invalid output asks once more with the errors.
export async function callForJson(connection, messages, schema, options = {}) {
  let conversation = messages;
  let attempts = 0;
  let calls = 0;
  let masked = 0;
  for (let round = 0; round < 2; round++) {
    const reply = await callModel(connection, { messages: conversation, json: true }, options);
    attempts += reply.attempts;
    calls++;
    masked += reply.privacy?.masked ?? 0;
    let value;
    let errors;
    try {
      value = extractJson(reply.text);
      errors = validate(schema, value);
    } catch (e) {
      errors = [e.message];
    }
    if (!errors.length) return { value, attempts, calls, masked, repaired: round > 0 };
    conversation = [
      ...conversation,
      { role: "assistant", content: reply.text.slice(0, 4000) },
      {
        role: "user",
        content: "Your reply was invalid: " + errors.slice(0, 5).join("; ") + ". Reply again with JSON only, matching the requested shape.",
      },
    ];
  }
  const error = Error("Model reply did not match the required format");
  error.code = "invalid_response";
  error.calls = calls;
  throw error;
}
