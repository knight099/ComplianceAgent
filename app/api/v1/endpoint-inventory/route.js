// Laptop inventory from a device-management system (ManageEngine Endpoint Central). Each laptop
// becomes encryption-posture evidence, so it counts in the laptop check and the coverage.
import { authenticate } from "../../../../lib/auth.mjs";
import { isGrantExecutor } from "../../../../lib/grant-executor-identity.mjs";
import { futureDated, futureResponse } from "../../../../lib/report-time.mjs";
import { saveEvidence } from "../../../../lib/store.mjs";
import { validateInventory } from "../../../../connectors/manageengine/index.mjs";

export const dynamic = "force-dynamic";

export async function POST(req) {
  const relay = await authenticate(req, "relay");
  if (!relay || isGrantExecutor(relay)) return new Response(null, { status: 403 });
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.body || []) {
    bytes += chunk.length;
    if (bytes > 32 * 1024 * 1024) return new Response(null, { status: 413 });
    chunks.push(chunk);
  }
  let report;
  try {
    report = validateInventory(JSON.parse(Buffer.concat(chunks)));
  } catch (e) {
    return Response.json({ error: e.message.startsWith("Invalid") ? e.message : "Invalid JSON" }, { status: 400 });
  }
  if (relay.source !== null && report.source !== relay.source) return new Response(null, { status: 403 });
  const future = futureDated(report);
  if (future) return futureResponse(future);
  const collector = report.system + "/1";
  let saved = 0;
  for (const d of report.devices) {
    // The laptop's own last contact is the observation time: an inventory read today does not make
    // a laptop that last checked in a month ago fresh.
    const observed = d.lastSeen && Date.parse(d.lastSeen) <= Date.parse(report.observedAt) ? d.lastSeen : report.observedAt;
    // An EDR inventory says the sensor is there, not whether the disk is encrypted: its own signal.
    const facts = report.system === "crowdstrike" ? [{ signal: "edr-sensor", status: d.sensor ?? "reporting" }] : [{ signal: "disk-encryption", protection: d.encryption }];
    await saveEvidence({
      source: d.name, collector, mode: "Imported", status: report.system === "crowdstrike" || d.encryption !== "Unknown" ? "Observed" : "Unknown", observed,
      via: report.source, os: d.os ?? null, facts,
    }, relay.organization_id);
    saved++;
  }
  return Response.json({ devices: saved, complete: report.errors.length === 0 });
}
