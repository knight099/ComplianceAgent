// Laptop fleet deployment. An administrator creates a deployment token in the app and downloads one
// installer per platform with the token and this server's address inside. IT pushes it through its
// own device management (Microsoft Intune, ManageEngine Endpoint Central, Jamf, Kandji, or a login
// script). On first run each laptop enrolls itself and receives its own key; afterwards it reports
// hourly. Re-running the installer is safe: an enrolled laptop is not enrolled again.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { database, organizationTransaction, scopedQuery } from "./store.mjs";

export class FleetError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const hash = (t) => createHash("sha256").update(t).digest("hex");

export async function createFleetToken(admin, { label, days = 90, maxDevices = null, folders = [] }) {
  if (typeof label !== "string" || !label.trim() || label.length > 120) throw new FleetError("Name the deployment, for example 'All Windows laptops'");
  const d = Number(days);
  if (!Number.isInteger(d) || d < 1 || d > 365) throw new FleetError("The token can be valid for 1 to 365 days");
  if (maxDevices !== null && maxDevices !== "" && (!Number.isInteger(Number(maxDevices)) || Number(maxDevices) < 1)) throw new FleetError("Maximum laptops must be a whole number");
  const roots = (Array.isArray(folders) ? folders : []).filter((f) => typeof f === "string" && f.trim()).map((f) => f.trim().slice(0, 300)).slice(0, 20);
  const token = "cfd_" + randomBytes(24).toString("base64url");
  const { rows } = await scopedQuery("assessment", admin.organization_id,
    `INSERT INTO fleet_tokens(organization_id,token_hash,label,folders,max_devices,created_by,expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp() + make_interval(days => $7)) RETURNING id, expires_at`,
    [admin.organization_id, hash(token), label.trim(), JSON.stringify(roots), maxDevices ? Number(maxDevices) : null, admin.name, d]);
  return { id: rows[0].id, token, expiresAt: rows[0].expires_at, label: label.trim() };
}

export async function listFleetTokens(org) {
  const { rows } = await scopedQuery("assessment", org,
    "SELECT id, label, folders, max_devices, enrolled, created_by, created_at, expires_at, revoked_at FROM fleet_tokens WHERE organization_id=$1 ORDER BY created_at DESC", [org]);
  return rows;
}

export async function revokeFleetToken(admin, id) {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw new FleetError("Invalid deployment");
  return organizationTransaction("assessment", admin.organization_id, async (db) => {
    const { rowCount } = await db.query("UPDATE fleet_tokens SET revoked_at=clock_timestamp() WHERE organization_id=$1 AND id=$2 AND revoked_at IS NULL", [admin.organization_id, id]);
    if (!rowCount) throw new FleetError("Deployment not found", 404);
    await db.query("INSERT INTO admin_events(organization_id,actor,action,target,detail) VALUES ($1,$2,'revoke_fleet_token',$3,'{}')", [admin.organization_id, admin.name, id]);
    return { revoked: true };
  });
}

// Called by a laptop: no session, only the deployment token. Returns the laptop's own key.
export async function enrollFromFleet({ token, hostname }, publicUrl) {
  if (typeof token !== "string" || !/^cfd_[A-Za-z0-9_-]{32}$/.test(token)) throw new FleetError("Invalid deployment token", 401);
  const host = typeof hostname === "string" ? hostname.trim().slice(0, 255) : "";
  // Device names must be unique across all customers: the host name plus a random suffix.
  const base = host.replace(/\.local$/i, "").replace(/[^A-Za-z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "laptop";
  const device = base + "-" + randomBytes(3).toString("hex");
  const key = randomBytes(32).toString("hex");
  const { rows } = await database().query("SELECT organization_id, folders FROM public.fleet_enroll($1,$2,$3,$4)", [hash(token), device, key, host || device]);
  if (!rows.length) throw new FleetError("This deployment token is expired, revoked or used up. Ask your administrator for a new installer.", 401);
  const roots = rows[0].folders ?? [];
  return { device, key, url: publicUrl + "/api/device", ...(roots.length ? { content_scan: { roots, ocr: false, paths: "relative" } } : {}) };
}

// ---------- installers ----------
const collector = (name) => readFileSync(join(process.cwd(), "collectors", name), "utf8");
const psQuote = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const shQuote = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";

export function windowsInstaller(server, token) {
  const posture = collector("windows.ps1");
  if (/^'@/m.test(posture)) throw Error("The Windows collector cannot be embedded");
  return `# ComplyOS laptop agent for Windows. Deploy through Microsoft Intune (Devices > Scripts, run as
# SYSTEM, 64-bit), ManageEngine Endpoint Central (Configurations > Custom Script) or a GPO startup
# script. Safe to run again. Uninstall: run with -Uninstall.
# It reads BitLocker status and the local Administrators group, signs the result and sends it to
# ComplyOS every hour. It does not read files, browsing or e-mail.
param([switch]$Uninstall)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Server = ${psQuote(server)}
$Token = ${psQuote(token)}
$Base = Join-Path $env:ProgramData 'ComplyOS'
if ($Uninstall) {
  Unregister-ScheduledTask -TaskName 'ComplyOS posture' -Confirm:$false -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $Base -Recurse -Force -ErrorAction SilentlyContinue
  Write-Output 'ComplyOS agent removed.'
  return
}
New-Item -ItemType Directory -Force -Path $Base | Out-Null
# Only SYSTEM and Administrators can read the folder (it holds this laptop's key).
icacls $Base /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' 'Administrators:(OI)(CI)F' | Out-Null
$Collector = @'
${posture.trimEnd()}
'@
Set-Content -LiteralPath (Join-Path $Base 'windows.ps1') -Value $Collector -Encoding UTF8
$Config = Join-Path $Base 'device.json'
if (-not (Test-Path -LiteralPath $Config)) {
  $Body = @{ token = $Token; hostname = $env:COMPUTERNAME } | ConvertTo-Json -Compress
  $Enrollment = Invoke-RestMethod -Uri ($Server + '/api/device/enroll') -Method Post -ContentType 'application/json' -Body $Body
  $Enrollment | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $Config -Encoding UTF8
}
$Arguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}\\windows.ps1" -Config "{0}\\device.json" -OutputPath "{0}\\latest.bundle"' -f $Base
$Action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $Arguments
$Trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Hours 1)
$Principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName 'ComplyOS posture' -Action $Action -Trigger $Trigger -Principal $Principal -Force | Out-Null
Start-ScheduledTask -TaskName 'ComplyOS posture'
Write-Output ('ComplyOS agent installed as ' + ((Get-Content -Raw -LiteralPath $Config | ConvertFrom-Json).device))
`;
}

export function macInstaller(server, token) {
  const posture = collector("macos-posture.sh");
  if (/^COMPLYOS_COLLECTOR_END$/m.test(posture)) throw Error("The macOS collector cannot be embedded");
  return `#!/bin/sh
# ComplyOS laptop agent for macOS. Deploy through Jamf Pro (Scripts, run as root), Kandji, Mosyle,
# Intune (macOS shell script, run as root) or ManageEngine. Safe to run again.
# Uninstall: sh complyos-macos.sh uninstall
# It reads FileVault status and the local admin group, signs the result and sends it to ComplyOS
# every hour. It does not read files, browsing or e-mail. Needs no Python.
set -eu
PATH=/usr/bin:/bin:/usr/sbin:/sbin; export PATH
SERVER=${shQuote(server)}
TOKEN=${shQuote(token)}
BASE="/Library/Application Support/ComplyOS"
PLIST=/Library/LaunchDaemons/com.complyos.posture.plist
if [ "$(id -u)" != 0 ]; then echo "Run as root (your device management does this)" >&2; exit 1; fi
if [ "\${1:-}" = uninstall ]; then
  launchctl bootout system/com.complyos.posture 2>/dev/null || true
  rm -f "$PLIST"; rm -rf "$BASE"; echo "ComplyOS agent removed."; exit 0
fi
umask 077
mkdir -p "$BASE"
cat > "$BASE/collect.sh" <<'COMPLYOS_COLLECTOR_END'
${posture.trimEnd()}
COMPLYOS_COLLECTOR_END
chmod 700 "$BASE/collect.sh"
if [ ! -s "$BASE/device.json" ]; then
  host=$(scutil --get ComputerName 2>/dev/null || hostname)
  host=$(printf '%s' "$host" | tr -cd 'A-Za-z0-9._ -')
  body=$(printf '{"token":"%s","hostname":"%s"}' "$TOKEN" "$host")
  curl -fsS --max-time 30 -H 'Content-Type: application/json' -d "$body" "$SERVER/api/device/enroll" -o "$BASE/device.json.tmp"
  mv "$BASE/device.json.tmp" "$BASE/device.json"
fi
cat > "$PLIST" <<PLIST_END
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.complyos.posture</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>$BASE/collect.sh</string><string>$BASE</string></array>
  <key>StartInterval</key><integer>3600</integer>
  <key>RunAtLoad</key><true/>
  <key>LowPriorityIO</key><true/>
</dict></plist>
PLIST_END
chmod 644 "$PLIST"
launchctl bootout system/com.complyos.posture 2>/dev/null || true
launchctl bootstrap system "$PLIST"
echo "ComplyOS agent installed as $(plutil -extract device raw -o - "$BASE/device.json")"
`;
}
