#!/bin/sh
# Install for the current IT-managed user after provisioning the enrollment file.
set -eu
unitdir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
base="${XDG_DATA_HOME:-$HOME/.local/share}/complyos"
if [ "${1:-}" = uninstall ]; then
  systemctl --user disable --now complyos.timer
  systemctl --user disable --now complyos-content.timer 2>/dev/null || true
  rm -f "$unitdir/complyos.service" "$unitdir/complyos.timer" "$base/linux.py" \
    "$unitdir/complyos-content.service" "$unitdir/complyos-content.timer" "$base/content_scan.py"
  systemctl --user daemon-reload
  exit 0
fi
umask 077
mkdir -p "$unitdir" "$base"
install -m 700 "$(dirname "$0")/linux.py" "$base/linux.py"
install -m 600 "${1:?provide enrollment JSON}" "$base/device.json"
cat > "$unitdir/complyos.service" <<UNIT
[Unit]
Description=Collect local privileged group evidence
[Service]
Type=oneshot
UMask=0077
ExecStart=/usr/bin/python3 "$base/linux.py" "$base/device.json" "$base/latest.bundle"
UNIT
cat > "$unitdir/complyos.timer" <<UNIT
[Unit]
Description=Collect ComplyOS evidence hourly
[Timer]
OnCalendar=hourly
Persistent=true
[Install]
WantedBy=timers.target
UNIT
# Optional daily data discovery, only when IT listed folders under content_scan.roots.
if grep -q '"content_scan"' "$base/device.json"; then
  install -m 700 "$(dirname "$0")/content_scan.py" "$base/content_scan.py"
  cat > "$unitdir/complyos-content.service" <<UNIT
[Unit]
Description=Scan approved folders for personal data and secrets
[Service]
Type=oneshot
UMask=0077
Nice=10
IOSchedulingClass=idle
ExecStart=/usr/bin/python3 "$base/content_scan.py" "$base/device.json" "$base/content.bundle"
UNIT
  cat > "$unitdir/complyos-content.timer" <<UNIT
[Unit]
Description=Run ComplyOS data discovery daily
[Timer]
OnCalendar=daily
RandomizedDelaySec=2h
Persistent=true
[Install]
WantedBy=timers.target
UNIT
fi
systemctl --user daemon-reload
systemctl --user enable --now complyos.timer
systemctl --user start complyos.service
if [ -f "$unitdir/complyos-content.timer" ]; then systemctl --user enable --now complyos-content.timer; fi
