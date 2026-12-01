// Check and run the SIEM and ticketing integrations configured in INTEGRATIONS_FILE.
//   node scripts/integrations.mjs check    validate the file and test each connection
//   node scripts/integrations.mjs run      deliver now (ignores back-off)
//   node scripts/integrations.mjs status   show delivery status
import { loadIntegrations, siemClient, ticketClient, siemKinds } from "../lib/integrations.mjs";
import { runIntegrations, integrationStatus } from "../lib/integration-sync.mjs";

const op = process.argv[2];
const setting = process.env.COMPLYOS_MONITOR_ORGANIZATION || "all";
const organization = setting === "all" ? "installation" : setting; // used for the connection test event
const configs = loadIntegrations();
if (!configs.length) {
  console.error("No integrations configured. Set INTEGRATIONS_FILE (see docs/integrations.md).");
  process.exit(1);
}
let failed = false;
if (op === "check") {
  for (const c of configs) {
    try {
      if (siemKinds.includes(c.type))
        await siemClient(c).send([{ id: `${organization}:test:${Date.now()}`, time: new Date().toISOString(), organization,
          category: "test", action: "integration.test", severity: "informational", details: { message: "ComplyOS connection test" } }]);
      else await ticketClient(c).check();
      console.log(`ok    ${c.id} (${c.type})`);
    } catch (e) {
      failed = true;
      console.log(`FAIL  ${c.id} (${c.type}): ${e.message}`);
    }
  }
} else if (op === "run" || op === "status") {
  const { database } = await import("../lib/store.mjs");
  try {
    const orgs = setting === "all"
      ? (await database().query("SELECT * FROM public.monitored_organizations() AS id")).rows.map((r) => r.id)
      : [setting];
    for (const org of orgs) {
      const mine = configs.filter((c) => !c.organizations || c.organizations.includes(org));
      if (op === "run")
        for (const r of await runIntegrations(org, mine, { force: true })) {
          if (r.error) failed = true;
          console.log(r.error ? `FAIL  ${org} ${r.id}: ${r.error}` : `ok    ${org} ${r.id}: ${r.sent} delivered`);
        }
      else console.log(JSON.stringify({ organization: org, integrations: await integrationStatus(org, "integration") }, null, 2));
    }
  } finally {
    await database().end();
  }
} else {
  console.error("Usage: node scripts/integrations.mjs check|run|status");
  process.exit(2);
}
process.exit(failed ? 1 : 0);
