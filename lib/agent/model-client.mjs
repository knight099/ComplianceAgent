// One resilient client for every model call ComplyOS makes.
// - Speaks OpenAI-compatible chat completions and the Anthropic Messages API.
// - Retries network errors, 429 and 5xx with backoff, honouring Retry-After.
// - Opens a per-endpoint circuit after repeated failures so a broken provider
//   fails fast instead of slowing every request.
// - AI_DISABLED=1 turns every model call off (the callers then use their rule fallbacks).

export class ModelError extends Error {
  constructor(message, code, status) {
    super(message);
    this.code = code; // disabled | circuit_open | http | timeout | network | invalid_response
    this.status = status;
  }
}

import { guardMessages } from "./privacy-guard.mjs";

const defaults = { retries: 2, timeoutMs: 30000, deadlineMs: 90000, maxTokens: 1500, baseDelayMs: 500 };
const circuits = new Map();
const breaker = { failures: 5, openMs: 60000 };

export function resetCircuits() {
  circuits.clear();
}

function circuitFor(endpoint, now) {
  const c = circuits.get(endpoint) ?? { failures: 0, openUntil: 0 };
  circuits.set(endpoint, c);
  if (c.openUntil > now()) throw new ModelError("Model provider temporarily disabled after repeated failures", "circuit_open");
  return c;
}

export function dialect(endpoint) {
  const url = new URL(endpoint);
  return url.hostname === "api.anthropic.com" || url.pathname.endsWith("/v1/messages") ? "anthropic" : "openai";
}

// Converts the neutral request into the provider's wire format.
export function toWire(kind, { model, messages, tools, maxTokens, json }) {
  if (kind === "anthropic") {
    const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const rest = messages
      .filter((m) => m.role !== "system")
      .map((m) => {
        if (m.role === "tool")
          return { role: "user", content: [{ type: "tool_result", tool_use_id: m.toolCallId, content: m.content }] };
        if (m.toolCalls?.length)
          return {
            role: "assistant",
            content: [
              ...(m.content ? [{ type: "text", text: m.content }] : []),
              ...m.toolCalls.map((c) => ({ type: "tool_use", id: c.id, name: c.name, input: c.arguments })),
            ],
          };
        return { role: m.role, content: m.content };
      });
    return {
      model,
      max_tokens: maxTokens,
      temperature: 0,
      ...(system ? { system } : {}),
      messages: rest,
      ...(tools?.length
        ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) }
        : {}),
    };
  }
  return {
    model,
    temperature: 0,
    max_tokens: maxTokens,
    messages: messages.map((m) => {
      if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
      if (m.toolCalls?.length)
        return {
          role: "assistant",
          content: m.content ?? null,
          tool_calls: m.toolCalls.map((c) => ({
            id: c.id,
            type: "function",
            function: { name: c.name, arguments: JSON.stringify(c.arguments) },
          })),
        };
      return { role: m.role, content: m.content };
    }),
    ...(tools?.length
      ? { tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) }
      : {}),
    ...(json && !tools?.length ? { response_format: { type: "json_object" } } : {}),
  };
}

// Normalizes either provider's reply to {text, toolCalls, usage}.
export function fromWire(kind, body) {
  if (kind === "anthropic") {
    if (!Array.isArray(body?.content)) throw new ModelError("Model returned no content", "invalid_response");
    return {
      text: body.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim(),
      toolCalls: body.content
        .filter((b) => b.type === "tool_use")
        .map((b) => ({ id: String(b.id), name: String(b.name), arguments: b.input ?? {} })),
      usage: { input: body.usage?.input_tokens ?? 0, output: body.usage?.output_tokens ?? 0 },
    };
  }
  const message = body?.choices?.[0]?.message;
  if (!message) throw new ModelError("Model returned no message", "invalid_response");
  const toolCalls = (message.tool_calls ?? []).map((c) => {
    let args;
    try {
      args = typeof c.function?.arguments === "string" ? JSON.parse(c.function.arguments || "{}") : c.function?.arguments ?? {};
    } catch {
      args = { __invalid: true };
    }
    return { id: String(c.id), name: String(c.function?.name), arguments: args };
  });
  return {
    text: typeof message.content === "string" ? message.content.trim() : "",
    toolCalls,
    usage: { input: body.usage?.prompt_tokens ?? 0, output: body.usage?.completion_tokens ?? 0 },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function callModel(connection, request, options = {}) {
  const o = { ...defaults, ...options };
  const send = o.send ?? fetch;
  const now = o.now ?? Date.now;
  const wait = o.sleep ?? sleep;
  if ((o.env ?? process.env).AI_DISABLED === "1") throw new ModelError("AI is turned off for this installation", "disabled");
  const kind = dialect(connection.endpoint);
  const circuit = circuitFor(connection.endpoint, now);
  // Privacy guard: always on, cannot be bypassed by callers.
  const guard = guardMessages(request.messages, { identifiers: request.identifiers ?? [], env: o.env ?? process.env });
  const body = JSON.stringify(
    toWire(kind, { ...request, messages: guard.messages, model: connection.model, maxTokens: request.maxTokens ?? o.maxTokens }),
  );
  const privacy = { masked: guard.masked, categories: guard.categories };
  const headers = { "Content-Type": "application/json" };
  if (kind === "anthropic") {
    headers["anthropic-version"] = "2023-06-01";
    if (connection.key) headers["x-api-key"] = connection.key;
  } else if (connection.key) headers.Authorization = "Bearer " + connection.key;

  const started = now();
  let attempt = 0;
  let lastError;
  while (attempt <= o.retries) {
    attempt++;
    let delay = o.baseDelayMs * 2 ** (attempt - 1) * (0.5 + Math.random());
    try {
      const response = await send(connection.endpoint, {
        method: "POST",
        cache: "no-store",
        redirect: "error",
        headers,
        body,
        signal: AbortSignal.timeout(o.timeoutMs),
      });
      if (!response.ok) {
        const retryable = response.status === 429 || response.status >= 500;
        const after = Number(response.headers.get("retry-after"));
        if (Number.isFinite(after) && after > 0) delay = Math.min(after * 1000, 10000);
        lastError = new ModelError("Model endpoint returned HTTP " + response.status, "http", response.status);
        if (!retryable) break;
      } else {
        const result = fromWire(kind, await response.json());
        circuit.failures = 0;
        return { ...result, attempts: attempt, latencyMs: now() - started, dialect: kind, privacy };
      }
    } catch (error) {
      lastError =
        error instanceof ModelError
          ? error
          : new ModelError(
              error?.name === "TimeoutError" ? "Model request timed out" : "Model endpoint unreachable",
              error?.name === "TimeoutError" ? "timeout" : "network",
            );
      if (lastError.code === "invalid_response") break;
    }
    if (attempt > o.retries || now() - started + delay > o.deadlineMs) break;
    await wait(delay);
  }
  circuit.failures++;
  if (circuit.failures >= breaker.failures) circuit.openUntil = now() + breaker.openMs;
  lastError.attempts = attempt;
  lastError.privacy = privacy;
  throw lastError;
}
