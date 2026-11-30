import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { scanSharing, validateSharingReport } from "../connectors/m365/index.mjs";
import { officeText } from "../lib/office-text.mjs";
import { executeRemoval } from "../connectors/remove-access.mjs";

const docx = (text) => execFileSync("python3", ["-c",
  "import zipfile,io,sys\nb=io.BytesIO()\nz=zipfile.ZipFile(b,'w',zipfile.ZIP_DEFLATED)\nz.writestr('word/document.xml','<w:t>'+sys.argv[1]+'</w:t>')\nz.writestr('word/media/x.bin','x'*10)\nz.close()\nsys.stdout.buffer.write(b.getvalue())",
  text]);

function graph({ evilDownload = false, failPermissions = false } = {}) {
  const g = "https://graph.microsoft.com/v1.0";
  const routes = {
    [g + "/sites/getAllSites"]: { value: [{ id: "s1", displayName: "HR" }] },
    [g + "/sites/s1/drives"]: { value: [{ id: "d1", name: "Documents" }] },
    [g + "/drives/d1/root/delta"]: { value: [{ id: "f1", name: "Benefits.docx", file: {}, shared: {}, size: 2000, webUrl: "https://contoso.sharepoint.com/f1" }, { id: "folder", name: "x", folder: {} }], "@odata.nextLink": g + "/drives/d1/root/delta?token=2" },
    [g + "/drives/d1/root/delta?token=2"]: { value: [
      { id: "f2", name: "menu.txt", file: {}, shared: {}, size: 10, webUrl: "https://contoso.sharepoint.com/f2" },
      { id: "f3", name: "photo.png", file: {}, shared: {}, size: 10, webUrl: "https://contoso.sharepoint.com/f3" },
      { id: "f4", name: "internal.txt", file: {}, shared: {}, size: 10 },
      { id: "f5", name: "private.txt", file: {}, size: 10 },
    ] },
    [g + "/drives/d1/items/f1/permissions"]: { value: [{ id: "p1", link: { scope: "anonymous", type: "edit" } }, { id: "p2", roles: ["read"] }] },
    [g + "/drives/d1/items/f2/permissions"]: { value: [{ id: "p3", link: { scope: "anonymous", type: "view" }, expirationDateTime: "2027-01-01T00:00:00Z" }] },
    [g + "/drives/d1/items/f3/permissions"]: { value: [{ id: "p4", link: { scope: "anonymous" } }] },
    [g + "/drives/d1/items/f4/permissions"]: { value: [{ id: "p5", link: { scope: "organization" } }] },
  };
  const calls = [];
  const send = async (url, init = {}) => {
    const key = url.origin + url.pathname + (url.search.includes("token=") ? url.search : "");
    calls.push({ url: url.href, auth: init.headers?.Authorization });
    if (url.pathname.endsWith("/content")) {
      const host = evilDownload ? "https://evil.example.com/dl" : "https://contoso.sharepoint.com/dl/" + url.pathname.split("/")[5];
      return new Response(null, { status: 302, headers: { location: host } });
    }
    if (url.hostname === "contoso.sharepoint.com") {
      return new Response(url.pathname.endsWith("f1") ? docx("Contact hr.lead@contoso.example or +91 98765 43210, PAN ABCPE1234F") : "Lunch menu: soup");
    }
    if (failPermissions && url.pathname.endsWith("/permissions")) return new Response("", { status: 403 });
    return routes[key] ? Response.json(routes[key]) : new Response("", { status: 404 });
  };
  return { send, calls };
}

test("finds anyone-links, reads files on the relay and reports only categories", async () => {
  const { send, calls } = graph();
  const r = await scanSharing({ token: "t", tenant: "contoso" }, send);
  validateSharingReport(r);
  const by = Object.fromEntries(r.findings.map((f) => [f.name, f]));
  assert.deepEqual(Object.keys(by).sort(), ["Benefits.docx", "menu.txt", "photo.png"], "org-only and unshared files are not findings");
  assert.equal(by["Benefits.docx"].decision, "PUBLIC_WITH_PERSONAL_DATA");
  assert.deepEqual(by["Benefits.docx"].categories, { email: 1, phone: 1, pan: 1 });
  assert.equal(by["menu.txt"].decision, "PUBLIC_NO_PERSONAL_DATA_FOUND");
  assert.equal(by["photo.png"].decision, "PUBLIC_NOT_INSPECTED");
  assert.equal(r.stats.organizationLinks, 1);
  assert.equal(r.coverage.complete, true);
  const raw = JSON.stringify(r);
  for (const v of ["hr.lead@contoso.example", "98765", "ABCPE1234F", "Lunch menu"]) assert.ok(!raw.includes(v), v);
  assert.ok(calls.filter((c) => c.url.includes("sharepoint.com/dl")).every((c) => !c.auth), "the token is never sent to the download host");
});

test("an unexpected download host is refused and partial reads are flagged", async () => {
  const evil = await scanSharing({ token: "t", tenant: "contoso" }, graph({ evilDownload: true }).send);
  assert.ok(evil.findings.every((f) => f.decision === "PUBLIC_NOT_INSPECTED"));
  assert.match(evil.findings[0].reason, /Unexpected download host/);
  const partial = await scanSharing({ token: "t", tenant: "contoso" }, graph({ failPermissions: true }).send);
  assert.equal(partial.coverage.complete, false);
});

test("office text extraction handles docx and rejects non-zip input", () => {
  assert.match(officeText(docx("Hello &amp; world")), /Hello & world/);
  assert.throws(() => officeText(Buffer.from("not a zip")), /ZIP/);
});

test("executor removes only anyone-links", async () => {
  const deleted = [];
  const send = async (url, init = {}) => {
    if (init.method === "DELETE") { deleted.push(url.pathname.split("/").pop()); return new Response(null, { status: 204 }); }
    return Response.json({ value: [{ id: "p1", link: { scope: "anonymous" } }, { id: "p2", link: { scope: "organization" } }, { id: "p3", roles: ["write"] }] });
  };
  const detail = await executeRemoval({ action: "m365.remove_anyone_links", account: "d1/f1" }, { token: "t" }, { send });
  assert.deepEqual(deleted, ["p1"]);
  assert.match(detail, /removed 1/);
});

test("library classification samples files and reports counts per library", async () => {
  const { classifyLibraries } = await import("../connectors/m365/index.mjs");
  const g = "https://graph.microsoft.com/v1.0";
  const send = async (url) => {
    const key = url.origin + url.pathname;
    if (url.pathname.endsWith("/content")) return new Response(null, { status: 302, headers: { location: "https://contoso.sharepoint.com/dl/" + url.pathname.split("/")[5] } });
    if (url.hostname === "contoso.sharepoint.com") return new Response(url.pathname.endsWith("h1") ? "Employee jane@corp.example PAN ABCPE1234F" : "Meeting notes");
    const routes = {
      [g + "/sites/getAllSites"]: { value: [{ id: "s1", displayName: "HR" }] },
      [g + "/sites/s1/drives"]: { value: [{ id: "d1", name: "Documents" }] },
      [g + "/drives/d1/root/delta"]: { value: [{ id: "h1", name: "staff.csv", file: {}, size: 10 }, { id: "h2", name: "notes.txt", file: {}, size: 10 }, { id: "h3", name: "photo.png", file: {}, size: 10 }] },
    };
    return routes[key] ? Response.json(routes[key]) : new Response("", { status: 404 });
  };
  const r = await classifyLibraries({ token: "t", tenant: "contoso" }, send);
  assert.equal(r.entries.length, 1);
  const lib = r.entries[0];
  assert.deepEqual([lib.location, lib.level, lib.files, lib.inspected], ["HR / Documents", "restricted", 3, 2]);
  assert.deepEqual(lib.filesWith, { email: 1, pan: 1 });
  assert.ok(!JSON.stringify(r).includes("jane@corp.example"));
});
