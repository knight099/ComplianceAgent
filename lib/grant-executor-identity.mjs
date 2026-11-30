export function isGrantExecutor(relay) {
  if (!relay?.source) return false;
  if (relay.executor === true) return true; // granted by an administrator in the app
  const configured = JSON.parse(process.env.REMEDIATION_EXECUTORS || "{}");
  const names = configured?.[relay.organization_id];
  return Array.isArray(names) && names.includes(relay.name);
}
