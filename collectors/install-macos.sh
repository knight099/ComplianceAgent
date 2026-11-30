#!/bin/sh
# Install the ComplyOS collectors for the current macOS user with launchd.
#   sh install-macos.sh /path/to/device.json      install (posture hourly; content scan daily if configured)
#   sh install-macos.sh uninstall                 remove
# Requires Python 3 (/usr/bin/python3, installed with the Xcode Command Line Tools).
set -eu
agents="$HOME/Library/LaunchAgents"
base="$HOME/Library/Application Support/ComplyOS"
posture=com.complyos.posture
content=com.complyos.content
if [ "${1:-}" = uninstall ]; then
  for job in $posture $content; do
    launchctl bootout "gui/$(id -u)/$job" 2>/dev/null || true
    rm -f "$agents/$job.plist"
  done
  rm -f "$base/macos.py" "$base/content_scan.py"
  echo "ComplyOS collectors removed. Your enrollment file in $base was kept."
  exit 0
fi
config=${1:?provide the enrollment JSON for this Mac}
/usr/bin/python3 -c 'import sys; sys.exit(sys.version_info < (3, 8))' 2>/dev/null || {
  echo "Python 3 is missing. Run: xcode-select --install, then run this installer again." >&2; exit 1; }
umask 077
mkdir -p "$agents" "$base"
here=$(cd "$(dirname "$0")" && pwd)
install -m 700 "$here/macos.py" "$base/macos.py"
install -m 600 "$config" "$base/device.json"

plist() { # label, interval seconds, script, output
  cat > "$agents/$1.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$1</string>
  <key>ProgramArguments</key><array>
    <string>/usr/bin/python3</string><string>$base/$3</string><string>$base/device.json</string><string>$base/$4</string>
  </array>
  <key>StartInterval</key><integer>$2</integer>
  <key>RunAtLoad</key><true/>
  <key>LowPriorityIO</key><true/>
  <key>Nice</key><integer>10</integer>
  <key>StandardErrorPath</key><string>$base/$1.log</string>
</dict></plist>
PLIST
  launchctl bootout "gui/$(id -u)/$1" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$agents/$1.plist"
}
plist $posture 3600 macos.py latest.bundle
if grep -q '"content_scan"' "$base/device.json"; then
  install -m 700 "$here/content_scan.py" "$base/content_scan.py"
  plist $content 86400 content_scan.py content.bundle
fi
echo "ComplyOS collectors installed. Posture is reported hourly$( [ -f "$agents/$content.plist" ] && echo ', data discovery daily')."
