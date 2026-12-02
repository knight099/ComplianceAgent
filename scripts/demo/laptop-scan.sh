#!/usr/bin/env bash
# Scan folders on THIS computer with the real endpoint agent and show it live on the demo dashboard.
#   scripts/demo/laptop-scan.sh ~/Documents/some-folder [more folders…]
# Start the dashboard first (npm run demo:mock) and open http://127.0.0.1:3100/audits/laptop
# Environment: DEMO_URL (default http://127.0.0.1:3100)  PACE seconds per file (default 0.4)
set -euo pipefail
cd "$(dirname "$0")/../.."
(($#)) || { echo "Give at least one folder to scan." >&2; exit 1; }
for d in "$@"; do [[ -d $d ]] || { echo "Not a folder: $d" >&2; exit 1; }; done
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
python3 - "$work/device.json" "$@" <<'PY'
import json, os, secrets, socket, sys
out, roots = sys.argv[1], [os.path.abspath(p) for p in sys.argv[2:]]
cfg = {"device": socket.gethostname().split(".")[0].upper(), "key": secrets.token_hex(32),
       "content_scan": {"roots": roots, "max_file_mb": 20, "ocr": True}}
fd = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
with os.fdopen(fd, "w") as f: json.dump(cfg, f)
PY
python3 collectors/content_scan.py "$work/device.json" "$work/report.bundle" \
  --live "${DEMO_URL:-http://127.0.0.1:3100}/api/demo/laptop" --pace "${PACE:-0.4}"
