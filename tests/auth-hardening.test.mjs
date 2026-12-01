import test from "node:test";
import assert from "node:assert/strict";
import { requireOperator, mayRunAudits } from "../lib/auth.mjs";
import { futureDated } from "../lib/report-time.mjs";

test("changes from another site are refused, API clients without Origin still work", async (t) => {
  const env = { AUTH_MODE: process.env.AUTH_MODE, OPERATOR_PASSWORD: process.env.OPERATOR_PASSWORD };
  t.after(() => Object.assign(process.env, env));
  Object.assign(process.env, { AUTH_MODE: "shared", OPERATOR_PASSWORD: "p".repeat(32) });
  const auth = "Basic " + Buffer.from("operator:" + "p".repeat(32)).toString("base64");
  const req = (origin) => new Request("https://complyos.test/api/v1/evidence-vault", { method: "POST",
    headers: { authorization: auth, host: "complyos.test", ...(origin ? { origin } : {}) } });
  assert.equal((await requireOperator(req("https://evil.example"))).status, 403, "a page on another site cannot use cached credentials");
  assert.equal((await requireOperator(req("null"))).status, 403, "an opaque origin is refused, not a server error");
  assert.equal((await requireOperator(req("https://complyos.test"))).name, "shared-operator");
  assert.equal((await requireOperator(req()))?.name, "shared-operator", "curl and relays send no Origin");
});

test("reviewers cannot approve plans, issue reports or seal the vault", (t) => {
  const mode = process.env.AUTH_MODE;
  t.after(() => (process.env.AUTH_MODE = mode));
  process.env.AUTH_MODE = "named";
  assert.equal(mayRunAudits({ role: "reviewer" }), false);
  assert.equal(mayRunAudits({ role: "analyst" }), true);
  assert.equal(mayRunAudits({ role: "admin" }), true);
  process.env.AUTH_MODE = "shared";
  assert.equal(mayRunAudits({}), true, "the single shared operator may");
});

test("reports dated in the future are refused", () => {
  const now = Date.parse("2026-12-01T10:00:00Z");
  assert.equal(futureDated({ observedAt: "2026-12-01T10:04:00Z" }, now), null, "small clock skew is fine");
  assert.equal(futureDated({ observedAt: "2027-01-01T00:00:00Z" }, now), "observedAt");
  assert.equal(futureDated({ observedAt: "2026-12-01T09:00:00Z", hrObserved: "2027-01-01T00:00:00Z" }, now), "hrObserved");
});
