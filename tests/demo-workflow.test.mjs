import test from "node:test";
import assert from "node:assert/strict";
import { changeDemo, demoView, freshDemo } from "../lib/demo-workspace.mjs";

test("guided demo runs from policies to a verified fix", () => {
  let state = freshDemo();
  assert.equal(state.analysis, null, "demo starts before the policies are read");

  state = changeDemo(state, { action: "analyze" });
  const view = demoView(state);
  assert.deepEqual(
    view.analysis.controls.map((c) => c.id).sort(),
    ["database", "identity", "laptops", "sharing"],
  );

  state = changeDemo(state, { action: "audit", scope: view.requested });
  assert.deepEqual(demoView(state).targets, ["pg", "entra", "aws", "github"]);

  const seen = [];
  for (let i = 0; i < 5; i++) {
    state = changeDemo(state, { action: "remediate" });
    seen.push(state.status);
  }
  assert.deepEqual(seen, ["proposed", "approved", "partial", "executed", "verified"]);
  const final = demoView(state);
  assert.ok(final.verifiedAt);
  for (const row of final.latest.filter((r) => ["database", "identity"].includes(r.id)))
    assert.equal(row.findings.length, 0);

  assert.equal(changeDemo(state, { action: "reset" }).analysis, null, "restart returns to step 1");
});
