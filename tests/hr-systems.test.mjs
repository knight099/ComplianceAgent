import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectWorkday } from "../connectors/hr/workday.mjs";
import { collectDarwinbox } from "../connectors/hr/darwinbox.mjs";
import { readHrInput } from "../connectors/hr/input.mjs";

function server(handler) {
  return new Promise((resolve) => {
    const s = createServer(async (req, res) => {
      let body = "";
      for await (const c of req) body += c;
      const out = handler(req, body);
      res.writeHead(out.status ?? 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out.body));
    });
    s.listen(0, "127.0.0.1", () => resolve({ s, url: `http://127.0.0.1:${s.address().port}` }));
  });
}

const PII = ["Asha Rao", "asha@acme.com", "+91 98765 43210", "Bengaluru", "1200000"];

test("Workday RaaS: ID, status and job profile only; ISU basic auth; unmapped statuses stop the run", async (t) => {
  const seen = [];
  const wd = await server((req) => {
    seen.push([req.url, req.headers.authorization]);
    return { body: { Report_Entry: [
      { Employee_ID: "W1", Worker_Status: "Active", Job_Profile: { descriptor: "Payroll Analyst" }, Legal_Name: "Asha Rao", Email: "asha@acme.com", Phone: "+91 98765 43210", City: "Bengaluru", Salary: "1200000" },
      { Employee_ID: "W2", Worker_Status: "Terminated", Job_Profile: { descriptor: "Engineer" } },
      { Employee_ID: "W3", Worker_Status: "On Leave" },
    ] } };
  });
  t.after(() => wd.s.close());
  const feed = await collectWorkday({ reportUrl: wd.url + "/ccx/service/customreport2/acme/isu/HR_Feed", user: "ISU_ComplyOS", password: "pw" });
  assert.deepEqual(feed.employees, [{ id: "W1", status: "active", role: "Payroll Analyst" }, { id: "W2", status: "terminated", role: "Engineer" }, { id: "W3", status: "active", role: null }]);
  assert.match(seen[0][0], /format=json/);
  assert.equal(seen[0][1], "Basic " + Buffer.from("ISU_ComplyOS:pw").toString("base64"));
  for (const v of PII) assert.ok(!JSON.stringify(feed).includes(v), v + " dropped");
  await assert.rejects(collectWorkday({ reportUrl: "http://workday.example.com/x", token: "t" }), /https/);
  await assert.rejects(collectWorkday({ reportUrl: wd.url, token: "t", active: ["active"] }), /"on leave" \(1\)/);
});

test("Darwinbox: POST with API and dataset keys; through the HR input every relay uses", async (t) => {
  const db = await server((req, body) => {
    const b = JSON.parse(body);
    if (b.api_key !== "AK" || b.datasetKey !== "DK") return { body: { status: 0, message: "invalid key" } };
    return { body: { status: 1, employee_data: [
      { employee_id: "D1", employee_status: "Active", designation: "HR Executive", full_name: "Asha Rao", personal_email: "asha@acme.com", mobile: "+91 98765 43210" },
      { employee_id: "D2", employee_status: "Inactive", designation: "Sales" },
      { employee_id: "D3", employee_status: "Resigned" },
    ] } };
  });
  t.after(() => db.s.close());
  const feed = await collectDarwinbox({ url: db.url + "/masterapi/employee", apiKey: "AK", datasetKey: "DK", user: "u", password: "p" });
  assert.deepEqual(feed.employees.map((e) => [e.id, e.status]), [["D1", "active"], ["D2", "terminated"], ["D3", "terminated"]]);
  for (const v of PII) assert.ok(!JSON.stringify(feed).includes(v), v + " dropped");
  await assert.rejects(collectDarwinbox({ url: db.url, apiKey: "bad", datasetKey: "DK" }), /invalid key/);

  const dir = mkdtempSync(join(tmpdir(), "hr-"));
  writeFileSync(join(dir, "scope.json"), JSON.stringify({ source: "payroll" }));
  const env = { ...process.env };
  t.after(() => { process.env = env; });
  Object.assign(process.env, { DARWINBOX_URL: db.url + "/masterapi/employee", DARWINBOX_API_KEY: "AK", DARWINBOX_DATASET_KEY: "DK" });
  const scope = await readHrInput("darwinbox", join(dir, "scope.json"));
  assert.equal(scope.source, "payroll");
  assert.equal(scope.employees.filter((e) => e.status === "terminated").length, 2);
});
