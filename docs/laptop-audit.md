# Laptop audit and IT installation

## Connection inventory

Status refers to code shipped in this repository. Live vendor qualification requires credentials, licensing and a customer-approved scope.

| Category | Providers | Current coverage |
|---|---|---|
| MDM / UEM | Microsoft Intune, Jamf, Workspace ONE | Intune has a read-only, fixture-tested encryption audit. Jamf and Workspace ONE are planned. |
| Identity | Active Directory, Entra ID, Okta | Entra has an exact employee-ID lookup. The laptop audit matches the Entra device ID in Intune to the issued inventory. Native on-premises AD and Okta inventory are planned. OIDC operator sign-in is a separate integration. |
| EDR | CrowdStrike, Microsoft Defender for Endpoint, SentinelOne | Planned. Defender sensor health is a separate signal from BitLocker. |
| DLP | Microsoft Purview, Forcepoint | Planned. Proposed evidence includes policy assignment and enforcement outcome. |
| Remote management | Microsoft Configuration Manager, ManageEngine, Tanium | ManageEngine Endpoint Central: inventory, encryption and last contact read natively (`relay/manageengine.mjs`). Others planned; IT can distribute collectors with its own tooling. |
| VPN / Zero Trust | Zscaler, GlobalProtect, Netskope | Planned. Proposed evidence includes posture verdict and protected application. |
| IT asset management | ServiceNow, Lansweeper | Supply a dated JSON inventory from an owner-reviewed export. Native APIs are planned. |
| SIEM | Splunk, Microsoft Sentinel | Native connectors are planned. The existing signed webhook delivers collection-health alerts to a configured receiver. |

Other enterprise connections include HR CSV/JSON, PostgreSQL grant checks, the Saviynt Analytics reader, scoped AWS IAM and GitHub CLI evidence, Trivy/Prowler report import and approved OpenAI-compatible model endpoints. The [operator guide](operator-guide.md) covers their configuration where available.

## Run the Intune audit

From the relay host use Node 24 and a Microsoft Graph token for the same tenant as the inventory. The read-only permission is `DeviceManagementManagedDevices.Read.All`. Confirm the token's visible scope and the tenant's Intune licensing. Supply `INTUNE_ACCESS_TOKEN` through the relay's secret manager. A laptop installation is optional for this API check.

Export the complete set of issued laptops in scope, including laptops absent from Intune. Use the directory **device ID** for matching, not the Entra object ID or Intune managed-device ID. A missing key is a valid input requiring review. Use the actual inventory observation time.

```json
{"observedAt":"2026-11-27T09:00:00Z","assets":[{"assetId":"IT-104","entraDeviceId":"84e8509d-482a-4793-a05c-ce431fd9ed10"}]}
```

```sh
umask 077
node relay/laptop-audit.mjs /secure/issued-laptops.json > /secure/intune-review.json
```

The local JSON report preserves one row per issued asset. Inventory and Intune device observations must be within the preceding 24 hours to count as current. Duplicate mappings require review. A failed page makes the collection unavailable. A missing match after a complete read means absent **within the credential's visible scope**. Intune's encryption flag is a management report; corroborating it with a local OS-volume observation is a separate check. Keep the inventory and report in the customer environment. This CLI does not upload them or take device actions.

## Install the endpoint collector

Use the endpoint collector when IT needs operating-system evidence from a specific device. The cloud relay and vendor tokens stay off employee laptops.

1. On the control-plane host, enroll each device once using `node scripts/evidence.mjs enroll LAPTOP-104 payments`. Use the same protected `DEVICE_KEYS_FILE` as the running app and set `DATA_DIR` for provisioning output. With Compose, `docker compose exec app node scripts/evidence.mjs enroll LAPTOP-104 payments` writes the enrollment inside the app's data volume. Enroll serially. Distribute only that device's generated JSON through IT's protected provisioning channel.
2. To upload automatically, add a `url` field with your HTTPS address ending in `/api/device` to the device JSON. Otherwise the collector writes a signed local bundle. Each enrollment uses its own HMAC key.
3. On Windows, place both PowerShell scripts together and run `.\install-windows.ps1 -Config C:\Secure\device.json` from their directory under the intended IT-managed account. The hourly scheduled task writes `%LOCALAPPDATA%\ComplyOS\latest.bundle`. It checks local Administrators membership and BitLocker protection of the OS volume. Missing permissions or an unavailable BitLocker cmdlet yield unknown evidence. The signed observation contains the protection verdict and excludes recovery keys.
4. On Linux, run `sh collectors/install-linux.sh /secure/device.json` in the intended account with a systemd user session. The hourly user timer collects sudo/wheel membership. This collector does not measure Linux disk encryption.
5. Check the initial bundle and upload receipt, confirm its device ID and observation time, and qualify the schedule across logout/reboot under your deployment account. Use `.\install-windows.ps1 -Uninstall` or `sh collectors/install-linux.sh uninstall` to remove scheduling and collector code. Remove retained device JSON and bundles through IT's retention procedure and remove the device's enrollment from the control-plane registry to revoke it.

Current installers are per-account scripts. Machine-wide signed packages, a managed Go agent, macOS collection, certificate rotation and fleet-wide updates remain planned.

## Scan laptops for personal data and secrets

The content scan collector (`collectors/content_scan.py`) looks inside files on enrolled company laptops and reports where personal data and secrets are stored. It runs daily at low priority and needs Python 3. It uses only the Python standard library.

**What it finds**

| Category | Examples |
| --- | --- |
| Personal data | Email addresses, phone numbers, Aadhaar numbers (checksum-verified), PAN, payment card numbers (Luhn-verified), US SSN, IBAN |
| Secrets in code and config | Private keys, AWS access keys, GitHub and Slack tokens, API keys and passwords assigned in code |

**What it reads**

- Code and config: `.py`, `.js`, `.ts`, `.java`, `.go`, `.sql`, `.yaml`, `.env`, notebooks and similar.
- Documents: `.txt`, `.csv`, `.md`, `.json`, `.xml`, `.log`, `.html`.
- Office files: `.docx`, `.xlsx`, `.pptx` and OpenDocument.
- PDF, when `pdftotext` (poppler) is installed.
- Images, only when `"ocr": true` is set and `tesseract` is installed. Otherwise images are counted as **not inspected**, never as clean.

**What leaves the laptop.** Only the data categories found, the number of matches, the file type, size, modified date and a SHA-256 hash of each file. File contents and the matched values themselves are never sent. Paths are relative to the scanned folder (`folder-1/...`), or hashed with `"paths": "hashed"`.

**Configure it.** Add a `content_scan` block to the device’s enrollment JSON before installing. Only the listed folders are scanned. Symbolic links are not followed. Dependency, cache, `.git` and system folders are always skipped.

```json
{
  "device": "LAPTOP-104",
  "key": "…",
  "url": "https://complyos.example.com/api/device",
  "content_scan": {
    "roots": ["~/Documents/Work", "~/Projects"],
    "exclude": ["*/Personal/*"],
    "ocr": false,
    "paths": "relative",
    "max_file_mb": 20,
    "time_limit_s": 1800
  }
}
```

Then install the collector as before. Both installers set up the daily scan only when `content_scan` is present: `install-linux.sh` uses a systemd timer, and `install-windows.ps1` uses a scheduled task when Python 3 is found. To test a configuration before rollout, run:

```sh
python3 collectors/content_scan.py device.json /tmp/bundle.json --print
```

**Review results** in **Operations → Laptop data scan**, or with `GET /api/v1/device-scans`. Each laptop shows files with findings, totals by category, files that could not be inspected, and whether the scan finished within its time and file limits.

**Before you roll this out.** Scanning employee devices is monitoring. Agree the scanned folders with your privacy and legal team, tell employees what is scanned and why, and keep personal folders out of `roots`. Local laws (for example India’s DPDP Act, GDPR, or works-council rules) may require a notice, a legitimate-interest assessment or consultation.

**Limits.** Matching uses patterns and checksums, so expect some false positives, such as numbers that happen to look like phone numbers. Scanned images need OCR. Encrypted or password-protected files are counted as unreadable. A macOS installer and a signed Windows package without a Python dependency are planned.

## macOS laptops

`collectors/macos.py` reports FileVault status (`fdesetup status`) and the members of the local `admin` group (`dscl`). Results are signed with the laptop's enrollment key, exactly as on Windows and Linux. The content scan collector also runs on macOS.

Install for the signed-in user (Python 3 comes with the Xcode Command Line Tools):

```sh
sh collectors/install-macos.sh /path/to/LAPTOP-104.json      # posture hourly, content scan daily if configured
sh collectors/install-macos.sh uninstall
```

The installer uses launchd agents at low priority. FileVault results: **Protected** (on), **Unencrypted** (off), **InProgress** (encryption still running, counted as not yet compliant) or **Unknown** (could not read, never counted as compliant). macOS laptops appear with Windows laptops in the Audit's laptop check. For fleet-wide deployment, distribute the script and enrollment files through your MDM (Jamf, Kandji or Intune for Mac).
