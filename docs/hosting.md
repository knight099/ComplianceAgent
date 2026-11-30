# Hosted ComplyOS

Run ComplyOS for several customers on one server. Each customer gets an **isolated stack**: its own PostgreSQL database, evidence volume, secrets, signing key and address (`https://<customer>.<your domain>`). A shared HTTPS proxy (Caddy) obtains certificates and routes each address to its customer. Relays and executors stay inside each customer's network and connect outbound to the customer's address.

```
customer network                     hosting server
relay / executor ── HTTPS ──▶  Caddy edge ──▶ acme:   app · migrate · monitor · PostgreSQL · volumes
                                          └─▶ globex: app · migrate · monitor · PostgreSQL · volumes
```

## Set up the server (once)

Requirements: Linux with Docker and Compose v2.24 or later, `openssl`, `jq`. You also need a wildcard DNS record `*.complyos.example.com` pointing at the server, with ports 80 and 443 open.

```sh
git clone https://github.com/knight099/ComplianceAgent.git /opt/complyos && cd /opt/complyos
export HOSTED_ROOT=/srv/complyos BASE_DOMAIN=complyos.example.com ACME_EMAIL=ops@yourcompany.com
scripts/hosted/tenant.sh build      # builds complyos-app:<commit> and tags it latest
scripts/hosted/tenant.sh edge       # starts the shared HTTPS proxy
```

Keep these variables in a root-only profile, for example `/etc/complyos.env`. For a test server without public DNS, set `BASE_DOMAIN=localhost TLS_ISSUER=internal`.

## Add a customer (about two minutes)

```sh
scripts/hosted/tenant.sh create acme priya.shah
```

The command:
1. Creates `/srv/complyos/tenants/acme/.env` with new random database and relay secrets, readable only by root. It uses individual sign-in (`AUTH_MODE=named`).
2. Starts the customer's stack and runs the database migrations.
3. Creates the first administrator and prints their password once.
4. Adds `acme.complyos.example.com` to the edge and reloads it.

Send the address, user name and password to the customer's administrator through a secure channel. From then on, the customer works in **Settings**: they invite people, connect systems (which creates their relay credentials) and enroll laptops.

## Run it day to day

| Task | Command |
| --- | --- |
| See every customer and its health | `scripts/hosted/tenant.sh list` |
| Back up one customer | `BACKUP_PASSPHRASE_FILE=/etc/complyos-backup.key scripts/hosted/tenant.sh backup acme` |
| Restore a backup | `BACKUP_PASSPHRASE_FILE=... scripts/hosted/tenant.sh restore acme /srv/complyos/backups/acme/<file>.tar.enc` |
| Upgrade everyone | `git pull && scripts/hosted/tenant.sh build && BACKUP_PASSPHRASE_FILE=... scripts/hosted/tenant.sh upgrade --all` |
| Upgrade one customer first (canary) | `... scripts/hosted/tenant.sh upgrade acme` |
| Remove a customer and all its data | `BACKUP_PASSPHRASE_FILE=... scripts/hosted/tenant.sh remove acme --confirm acme` |

Before the upgrade, each customer is backed up. The database migrations then run, and the health is printed. To roll back, set `COMPLYOS_IMAGE=complyos-app:<previous commit>` in the customer's `.env`, run `upgrade` for that customer, and restore the backup taken before the upgrade.

Removal requires typing the name twice and always takes a final backup first. The customer's directory moves to `/srv/complyos/removed/` and its backups stay in `/srv/complyos/backups/<customer>/`. Delete them according to your contract's retention terms.

Nightly backups for every customer, from root's crontab:

```cron
30 1 * * * . /etc/complyos.env; for t in $(ls /srv/complyos/tenants); do BACKUP_PASSPHRASE_FILE=/etc/complyos-backup.key /opt/complyos/scripts/hosted/tenant.sh backup "$t"; done >> /var/log/complyos-backups.log 2>&1
```

Copy `/srv/complyos/backups` off the server every night.

## Isolation

- **Separate databases:** each customer's PostgreSQL runs in its own container and network and is never on the shared network. Inside a customer's database, the existing row-level security still applies.
- **Separate secrets:** each customer has its own database passwords, relay credentials, report signing key and device keys. A login for one customer is rejected by every other (tested in CI).
- **Shared edge:** only each customer's app joins the shared proxy network, under its own name.
- **Shared image:** all customers run the same application image, so upgrades are uniform. The `.env` file records which image a customer runs.

## Checked in CI

The **Hosted customer lifecycle** job (`scripts/ci-hosted.sh`) does the following:
1. Starts the edge and creates two customers.
2. Checks that each answers on its own address and that one customer's login is refused by the other.
3. Writes data, backs up, writes more data and restores, then checks that only the backed-up data remains.
4. Upgrades both customers.
5. Removes one, and checks that its address and data volumes are gone while the other keeps running.

## Limits and next steps

- **One server.** For high availability, run customers on several servers behind a load balancer, or move databases to a managed PostgreSQL service with point-in-time recovery.
- **Monitoring.** Point an uptime monitor at `https://<customer>.<domain>/api/health` for each customer, and ship container logs (JSON) to your log platform.
- **Customer-managed keys.** For customers who need their own report signing key, mount it and set `REPORT_SIGNING_KEY_FILE` in that customer's `.env`.
