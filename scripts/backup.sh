#!/usr/bin/env bash
# Encrypted backup of the ComplyOS PostgreSQL database and evidence volume.
# Usage: BACKUP_PASSPHRASE_FILE=/secure/backup.key scripts/backup.sh [backup-dir]
# Schedule nightly with cron or a systemd timer. Copy the output off this host.
set -euo pipefail
dir=${1:-backups}
key=${BACKUP_PASSPHRASE_FILE:?set BACKUP_PASSPHRASE_FILE to a file holding the encryption passphrase}
test -s "$key" || { echo "Passphrase file is empty or missing" >&2; exit 1; }
umask 077
mkdir -p "$dir"
stamp=$(date -u +%Y%m%dT%H%M%SZ)
out="$dir/complyos-$stamp.tar.enc"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

docker compose exec -T db pg_dump -U complyos -d complyos --format=custom > "$work/database.dump"
docker compose exec -T app tar -C /app/.data -cf - . > "$work/evidence.tar"
printf '{"created":"%s","format":1}\n' "$stamp" > "$work/manifest.json"
(cd "$work" && sha256sum database.dump evidence.tar manifest.json > SHA256SUMS)
tar -C "$work" -cf - manifest.json SHA256SUMS database.dump evidence.tar |
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass "file:$key" -out "$out"

# Keep the newest 14 backups.
ls -1t "$dir"/complyos-*.tar.enc | tail -n +15 | xargs -r rm --
echo "$out"
