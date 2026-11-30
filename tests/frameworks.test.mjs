import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { builtIn, controlStatus, signals, validateFramework } from "../lib/frameworks.mjs";

test("every built-in control uses known signals and unique IDs", () => {
  for (const f of builtIn) {
    const ids = f.controls.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length, f.id);
    for (const c of f.controls) assert.ok(c.signals.every((s) => Object.hasOwn(signals, s)), f.id + " " + c.id);
  }
  assert.deepEqual(builtIn.map((f) => f.id), ["soc2", "iso27001", "pci-dss", "dpdp"]);
});

test("a control is only as strong as its weakest evidence", () => {
  const control = { id: "X", title: "t", signals: ["check:database", "platform:retention"] };
  const ok = { status: "supported", detail: "" };
  assert.equal(controlStatus(control, { "check:database": ok, "platform:retention": ok }).status, "supported");
  assert.equal(controlStatus(control, { "check:database": ok, "platform:retention": { status: "not assessed", detail: "" } }).status, "not assessed");
  assert.equal(controlStatus(control, { "check:database": { status: "gap", detail: "" }, "platform:retention": { status: "not assessed", detail: "" } }).status, "gap");
});

test("uploaded frameworks are validated; the RBI template is accepted", () => {
  const rbi = validateFramework(JSON.parse(readFileSync("docs/frameworks/rbi-template.json", "utf8")));
  assert.equal(rbi.controls.length, 4);
  assert.throws(() => validateFramework({ id: "soc2", name: "x", version: "1", controls: [{ id: "a", title: "b", signals: ["check:database"] }] }), /built-in/);
  assert.throws(() => validateFramework({ id: "mine", name: "x", version: "1", controls: [{ id: "a", title: "b", signals: ["check:everything"] }] }), /must list signals/);
});
