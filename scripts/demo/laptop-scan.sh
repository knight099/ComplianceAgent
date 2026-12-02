#!/usr/bin/env bash
# Scan a folder on THIS computer with the real endpoint agent, as step 3 of the live audit.
#   scripts/demo/laptop-scan.sh ~/Documents/some-folder
# Start the dashboard first (npm run demo:mock), approve the audit plan, then run this. The dashboard
# starts the agent itself, so the fix step knows which folder to quarantine files from.
# Environment: DEMO_URL (default http://127.0.0.1:3100)
set -euo pipefail
(($# == 1)) || { echo "Give one folder to scan." >&2; exit 1; }
[[ -d $1 ]] || { echo "Not a folder: $1" >&2; exit 1; }
url=${DEMO_URL:-http://127.0.0.1:3100}
folder=$(cd "$1" && pwd)
body=$(python3 -c 'import json,sys; print(json.dumps({"folder": sys.argv[1]}))' "$folder")
curl -fsS -H "Origin: $url" -H "Content-Type: application/json" -d "$body" "$url/api/demo/laptop/scan"
echo
