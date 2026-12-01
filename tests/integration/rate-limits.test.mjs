import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import pg from "pg";
import { database, migrate } from "../../lib/store.mjs";
import { createSharedLimiter } from "../../lib/rate-limit.mjs";

test("shared rate limits in PostgreSQL: atomic across concurrent replicas, windows reset, no addresses stored", async (t) => {
  if (!process.env.COMPLYOS_TEST_DATABASE_URL) throw Error("Provide COMPLYOS_TEST_DATABASE_URL");
  process.env.DATABASE_URL = process.env.COMPLYOS_TEST_DATABASE_URL;
  const pool = database();
  t.after(() => pool.end());
  await migrate();
  // Three "replicas", each with its own connection pool.
  const pools = [0, 1, 2].map(() => new pg.Pool({ connectionString: process.env.COMPLYOS_TEST_DATABASE_URL, max: 4 }));
  t.after(() => Promise.all(pools.map((p) => p.end())));
  const limiters = pools.map((p) => createSharedLimiter(async (key, seconds) => (await p.query("SELECT hits, reset_at FROM public.rate_hit($1,$2)", [key, seconds])).rows[0]));
  const key = "/api/v1/|203.0.113.7|" + Date.now();
  const results = await Promise.all(Array.from({ length: 30 }, (_, i) => limiters[i % 3](key, 20, 60)));
  assert.equal(results.filter((r) => r.allowed).length, 20, "exactly the limit is allowed across replicas");
  assert.ok(results.every((r) => r.shared));
  const stored = await pool.query("SELECT key FROM rate_limits");
  assert.ok(stored.rows.every((r) => /^[a-f0-9]{64}$/.test(r.key) && !r.key.includes("203.0.113.7")));
  // An expired window starts again at one.
  const hashed = createHash("sha256").update(key).digest("hex");
  await pool.query("UPDATE rate_limits SET window_end = now() - interval '1 second' WHERE key = $1", [hashed]);
  const again = await limiters[0](key, 20, 60);
  assert.deepEqual([again.allowed, again.remaining], [true, 19]);
  await assert.rejects(pool.query("SELECT * FROM public.rate_hit('not-a-hash', 60)"), /invalid rate limit key/);
});
