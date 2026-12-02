#!/bin/sh
# ComplyOS macOS posture collector (no Python needed): FileVault status and local administrators,
# signed with the device key and uploaded. Runs hourly as root from a LaunchDaemon installed by the
# deployment package. Usage: macos-posture.sh /Library/Application\ Support/ComplyOS
set -eu
# System tools only (a test can point COMPLYOS_PATH at stand-ins).
PATH=${COMPLYOS_PATH:-/usr/bin:/bin:/usr/sbin:/sbin}; export PATH
base=${1:-"/Library/Application Support/ComplyOS"}
read_field() { plutil -extract "$1" raw -o - "$base/device.json" 2>/dev/null || true; }
device=$(read_field device)
key=$(read_field key)
url=$(read_field url)
[ -n "$device" ] && [ -n "$key" ] || { echo "Not enrolled: $base/device.json is missing" >&2; exit 1; }

protection=Unknown
if status=$(fdesetup status 2>/dev/null); then
  case "$status" in
    *"FileVault is On"*) protection=Protected ;;
    *"Encryption in progress"*|*"Decryption in progress"*) protection=InProgress ;;
    *"FileVault is Off"*) protection=Unencrypted ;;
  esac
fi

json_escape() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
if members=$(dscl . -read /Groups/admin GroupMembership 2>/dev/null); then
  list=""
  for m in $(printf '%s' "$members" | sed 's/^GroupMembership://'); do
    list="$list${list:+,}\"$(json_escape "$m")\""
  done
  admins="{\"group\":\"Local administrators\",\"members\":[$list],\"status\":\"Observed\"}"
  overall=Observed
else
  admins='{"group":"Local administrators","status":"Unknown"}'
  overall=$([ "$protection" = Unknown ] && echo Unknown || echo Observed)
fi
observed=$(date -u +%Y-%m-%dT%H:%M:%SZ)
payload="{\"source\":\"$(json_escape "$device")\",\"mode\":\"Imported\",\"status\":\"$overall\",\"collector\":\"macos-posture/1\",\"observed\":\"$observed\",\"facts\":[$admins,{\"signal\":\"filevault\",\"protection\":\"$protection\"}]}"
mac=$(printf '%s' "$payload" | openssl dgst -sha256 -hmac "$key" | awk '{print $NF}')
encoded=$(printf '%s' "$payload" | base64 | tr -d '\n')
bundle="{\"device\":\"$(json_escape "$device")\",\"payload\":\"$encoded\",\"mac\":\"$mac\",\"keyEncoding\":\"hex-text\"}"
umask 077
printf '%s' "$bundle" > "$base/latest.bundle"
case "$url" in
  https://*) curl -fsS --max-time 30 -H 'Content-Type: application/json' --data-binary @"$base/latest.bundle" "$url" >/dev/null ;;
  "") ;;
  *) echo "HTTPS required" >&2; exit 1 ;;
esac
