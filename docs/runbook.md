# Operations runbook

One page for running a ComplyOS installation. Commands run from the repository root on the server, as a user that can run Docker.

## Install

```sh
git clone https://github.com/knight099/ComplianceAgent.git && cd ComplianceAgent
(umask 077; set -C; for key in POSTGRES_PASSWORD APP_DB_PASSWORD WORKER_DB_PASSWORD OPERATOR_PASSWORD RELAY_TOKEN; do
  echo "$key=$(openssl rand -hex 32)"; done > .env)
echo "DOMAIN=complyos.example.com" >> .env      # the name users will open
docker compose -f compose.yaml -f compose.https.yaml up -d --build --wait
curl -fsS https://complyos.example.com/api/health
```

For a host without a public DNS name, add `TLS_ISSUER=internal` to `.env`. Caddy then issues its own certificate. Install Caddy’s root certificate on users’ machines or use your company’s certificate instead.

For any installation used by more than one person, configure company sign-in (`AUTH_MODE=oidc`). See the [operator guide](operator-guide.md#use-an-enterprise-identity-provider-for-operator-apis).

## Check health

| Check | Command | Healthy result |
| --- | --- | --- |
| App and database | `curl -fsS https://$DOMAIN/api/health` | `{"status":"ok","database":"ok"}` |
| Containers | `docker compose ps` | `app` and `caddy` are `healthy`, `migrate` exited `0` |
| Data sources | Operations → Collection health | No source older than 24 hours |
| Logs | `docker compose logs --since 1h app \| grep '"level":"error"'` | No lines |

Every API response carries an `X-Request-Id` header. Search the app logs for that ID to find the matching log lines.

Write routes are rate-limited per client address: 60 relay uploads, 120 device uploads and 20 AI requests per minute. A blocked client receives `429` with `Retry-After`. Set `RATE_LIMIT_DISABLED=1` only while investigating a false positive.

## Monitor

Set `METRICS_TOKEN` and use the Prometheus setup in `deploy/monitoring/`, which has 13 ready alert rules. See [high availability and monitoring](high-availability.md).

SIEM and ticketing delivery: `docker compose exec collection-monitor node scripts/integrations.mjs status`, or **Settings → SIEM and ticketing**. See [integrations](integrations.md).

## Back up

Create a passphrase once and store a copy in your password manager. Without it, backups cannot be read.

```sh
sudo install -m 600 /dev/null /etc/complyos-backup.key
openssl rand -hex 32 | sudo tee /etc/complyos-backup.key > /dev/null
```

Nightly at 02:15, from the installation’s crontab:

```cron
15 2 * * * cd /opt/ComplianceAgent && BACKUP_PASSPHRASE_FILE=/etc/complyos-backup.key scripts/backup.sh /var/backups/complyos >> /var/log/complyos-backup.log 2>&1
```

Each backup is one encrypted file with the database, the evidence volume and a checksum list. Encryption is authenticated (AES-256-GCM in 1 MiB chunks, key derived from the passphrase with scrypt; `scripts/backup-crypt.mjs`): any change, truncation, reordering or added data makes the restore stop before it replaces anything. The passphrase must be at least 16 characters. Backups run Node on the host if it has Node 20 or newer, otherwise inside the app image. Backups made before December 2026 (AES-CBC) still restore, with a notice. The script keeps the latest 14. **Copy them to separate storage** (S3, Azure Blob or a backup server) every night.

## Restore

Test a restore at least once a month on a spare installation.

```sh
BACKUP_PASSPHRASE_FILE=/etc/complyos-backup.key scripts/restore.sh /var/backups/complyos/complyos-<time>.tar.enc
```

The script checks the checksums, stops the app, replaces the database and evidence, and starts the app again. Pause relays first so no upload arrives during the restore.

## Upgrade

```sh
BACKUP_PASSPHRASE_FILE=/etc/complyos-backup.key scripts/backup.sh /var/backups/complyos
git pull
docker compose -f compose.yaml -f compose.https.yaml up -d --build --wait
curl -fsS https://$DOMAIN/api/health
```

The `migrate` service applies database changes before the app starts. If the app is unhealthy after an upgrade, check `docker compose logs migrate app`. To roll back, check out the previous commit, rebuild, and restore the backup taken before the upgrade.

Upgrading from a version before 30 November 2026: the app now runs as a non-root user. Run this once after the upgrade:

```sh
docker compose run --rm --user root --entrypoint chown app -R node:node /app/.data
```

Upgrading past 1 December 2026 (security fixes):
- **SAML:** the config needs `idpIssuer`. Sign-in started from the identity provider's app tile is off unless you add `"allowIdpInitiated": true`.
- **Go relay updates:** sign manifests again with the new `scripts/sign-relay-update.mjs`. One manifest now covers every platform, and older manifests are refused.
- **Approvals and admin rights:** existing approvers and admins keep their rights. New grants made in Settings need a second administrator.
- **Collection monitor:** it now serves every organization (`COMPLYOS_MONITOR_ORGANIZATION=all`).
- **Report signing key:** it can now be rotated. See [the operator guide](operator-guide.md#issue-a-signed-audit-report-for-auditors).

## Rotate credentials

| Credential | How |
| --- | --- |
| Relay token | Issue a new source-bound relay credential, update the relay host, then revoke the old one. See [individual credentials](operator-guide.md#individual-operator-and-relay-credentials). |
| Operator password (shared mode) | Change `OPERATOR_PASSWORD` in `.env`, run `docker compose up -d app`. |
| App and worker database passwords | Change `APP_DB_PASSWORD` or `WORKER_DB_PASSWORD` in `.env`, then run `docker compose up -d`. The migrate job sets the new passwords before the app restarts. |
| Database administrator password | Run `docker compose exec db psql -U complyos -c "\password complyos"`, then put the same value in `POSTGRES_PASSWORD`. |
| Backup passphrase | Create a new key file. Older backups still need the old key, so keep it until they expire. |

## When something breaks

| Symptom | First step |
| --- | --- |
| Health returns 503 | `docker compose ps db`, then `docker compose logs db` |
| `migrate` failed | `docker compose logs migrate`. Fix the cause, then `docker compose up -d` |
| A source shows as stale | On the relay host, check its timer and logs. Then run the relay by hand. |
| Users get 429 | Several users behind one address. Check the `rate limited` log lines and their paths. |
| Disk full | `docker system df`, prune old images with `docker image prune`. Do not delete volumes. |
