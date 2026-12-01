#!/usr/bin/env bash
# Restore a backup made by scripts/backup.sh into the running Compose installation.
# Usage: BACKUP_PASSPHRASE_FILE=/secure/backup.key scripts/restore.sh backups/complyos-<time>.tar.enc
# This REPLACES the current database and evidence. Stop relays first.
set -euo pipefail
file=${1:?backup file required}
key=${BACKUP_PASSPHRASE_FILE:?set BACKUP_PASSPHRASE_FILE}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
here=$(cd "$(dirname "$0")" && pwd)
crypt() {
  if command -v node >/dev/null && node -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)'; then
    node "$here/backup-crypt.mjs" "$1" "$key"
  else
    docker compose run --rm -T --no-deps -v "$(cd "$(dirname "$key")" && pwd)/$(basename "$key"):/run/complyos-backup.key:ro" \
      --entrypoint node app scripts/backup-crypt.mjs "$1" /run/complyos-backup.key
  fi
}
# Everything is decrypted and checked before anything is replaced; pipefail stops on a failed check.
if [ "$(head -c 8 "$file")" = "Salted__" ]; then
  echo "Restoring an older backup (AES-CBC, integrity from its checksums only)." >&2
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$key" -in "$file" | tar -C "$work" -xf -
else
  crypt decrypt < "$file" | tar -C "$work" -xf -
fi
(cd "$work" && sha256sum -c --quiet SHA256SUMS) || { echo "Backup failed its integrity check" >&2; exit 1; }

docker compose stop app collection-monitor
docker compose exec -T db pg_restore -U complyos -d complyos --clean --if-exists --no-owner --exit-on-error < "$work/database.dump"
docker compose run --rm -T --no-deps --user root --entrypoint sh app \
  -c 'find /app/.data -mindepth 1 -delete && tar -C /app/.data -xf - && chown -R node:node /app/.data' < "$work/evidence.tar"
docker compose up -d --no-build app collection-monitor
echo "Restored $(cat "$work/manifest.json")"
