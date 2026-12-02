import test from "node:test";
import assert from "node:assert/strict";
import { clientKey, createLimiter, ruleFor } from "../lib/rate-limit.mjs";

test("limiter blocks after the limit and resets after the window", () => {
  let time = 0;
  const check = createLimiter(() => time);
  for (let i = 0; i < 3; i++) assert.equal(check("k", 3, 60).allowed, true);
  const blocked = check("k", 3, 60);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfter, 60);
  assert.equal(check("other", 3, 60).allowed, true, "keys are independent");
  time = 60_000;
  assert.equal(check("k", 3, 60).allowed, true);
});

test("limiter memory is bounded", () => {
  const check = createLimiter(() => 0, 5);
  for (let i = 0; i < 50; i++) check("k" + i, 1, 60);
  assert.equal(check("k49", 1, 60).allowed, false, "recent key kept");
});

test("rules cover write routes only", () => {
  assert.ok(ruleFor("/api/ai", "POST"));
  assert.ok(ruleFor("/api/v1/access-reviews", "POST"));
  assert.equal(ruleFor("/api/v1/access-reviews", "GET"), undefined);
  assert.equal(ruleFor("/api/health", "GET"), undefined);
});

test("client key uses the proxy-added forwarded address", () => {
  const h = new Headers({ "x-forwarded-for": "6.6.6.6, 10.0.0.5" });
  assert.equal(clientKey(h), "10.0.0.5");
  assert.equal(clientKey(new Headers()), "direct");
});

test("shared limiter: counts come from the shared store, keys are hashed, memory fallback on error", async () => {
  const { createSharedLimiter } = await import("../lib/rate-limit.mjs");
  const store = new Map();
  const seen = [];
  const hit = async (key, seconds) => {
    seen.push(key);
    const e = store.get(key) ?? { hits: 0, reset_at: new Date(Date.now() + seconds * 1000) };
    e.hits++;
    store.set(key, e);
    return e;
  };
  // Two replicas share one store.
  const a = createSharedLimiter(hit), b = createSharedLimiter(hit);
  assert.equal((await a("/api/v1/|10.0.0.5", 3, 60)).allowed, true);
  assert.equal((await b("/api/v1/|10.0.0.5", 3, 60)).allowed, true);
  assert.equal((await a("/api/v1/|10.0.0.5", 3, 60)).allowed, true);
  const blocked = await b("/api/v1/|10.0.0.5", 3, 60);
  assert.equal(blocked.allowed, false, "the fourth request across both replicas is refused");
  assert.ok(blocked.retryAfter >= 59 && blocked.retryAfter <= 60);
  assert.ok(seen.every((k) => /^[a-f0-9]{64}$/.test(k) && !k.includes("10.0.0.5")), "addresses are hashed");
  let errors = 0;
  const down = createSharedLimiter(async () => { throw Object.assign(Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }); }, { onError: () => errors++ });
  const r = await down("k", 1, 60);
  assert.deepEqual([r.allowed, r.shared], [true, false]);
  assert.equal((await down("k", 1, 60)).allowed, false, "the replica's own window still limits");
  assert.equal(errors, 2);
});
