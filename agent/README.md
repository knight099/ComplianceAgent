# complyos-relay (Go)

A single program that runs inside your network, collects read-only evidence and sends it to ComplyOS. It has no runtime dependencies and runs on Linux, macOS and Windows.

## Install and enroll

1. In ComplyOS, open **Settings → Enroll a Go relay**. Enter a relay name and the source it reports for, for example `github:acme`. Tick **Executor** only for a host that performs approved removals. You receive a one-time token, valid for 24 hours.
2. Copy the binary for your platform (`complyos-relay-linux-amd64`, `-darwin-arm64`, `-windows-amd64.exe`, …) to the relay host, then run:

   ```sh
   complyos-relay enroll --url https://complyos.example.com --token enr_... --identity /var/lib/complyos/identity.json
   ```

   The relay creates an Ed25519 key pair on this host. Only the public key is sent to ComplyOS, and the private key stays in the identity file (mode 600). The token cannot be used again.

## Configure jobs

`/etc/complyos/relay.json`:

```json
{
  "identity": "/var/lib/complyos/identity.json",
  "spool": "/var/lib/complyos/spool",
  "intervalMinutes": 60,
  "jobs": [
    { "type": "github", "org": "acme", "tokenEnv": "GITHUB_TOKEN", "hr": "/secure/hr.json", "mapping": "/secure/github-logins.json" },
    { "type": "entra", "tenant": "contoso.onmicrosoft.com", "tokenEnv": "ENTRA_ACCESS_TOKEN", "hr": "/secure/hr.csv", "idColumn": "employee_id", "statusColumn": "status" },
    { "type": "exec", "command": ["node", "relay/aws-access.mjs", "/secure/hr.json", "/secure/aws.json"], "endpoint": "/api/v1/leaver-access" }
  ]
}
```

- `github` and `entra` run inside the binary. The tokens come from environment variables, never from the config file.
- `exec` runs any existing ComplyOS connector (AWS, Microsoft 365 or PostgreSQL) and sends the JSON it prints.

Commands:

| Command | What it does |
| --- | --- |
| `complyos-relay run --config …` | Runs the jobs every `intervalMinutes`, uploads results, checks for updates |
| `complyos-relay once --config …` | Runs the jobs once and uploads |
| `complyos-relay flush --config …` | Uploads queued reports only |
| `complyos-relay update --config …` | Installs a signed update now |
| `complyos-relay version` | Prints the version |

Run `run` under systemd, launchd or a Windows service. The service manager must restart it after updates.

## Security

- **Signed requests:** every request carries an Ed25519 signature over the method, path, timestamp, a random nonce and the body hash. ComplyOS refuses requests older than five minutes, a reused nonce, a changed body and revoked relays.
- **Encrypted offline queue:** reports wait in the spool encrypted with AES-256-GCM, under a key derived from the relay's private key, until ComplyOS acknowledges them. Uploads are idempotent, so retries never duplicate data. A queue file that was changed, or copied from another relay, is rejected.
- **Signed updates only:** the binary contains the vendor's update public key (`UPDATE_KEY` at build time). It installs an update only if all of these hold:
  - the manifest entry is signed with the matching private key;
  - the entry is for its own platform (OS and architecture are part of the signed message);
  - the version is newer than the one it runs, so an old signed release cannot be replayed;
  - the download matches the signed SHA-256.

  The running binary is moved aside to `complyos-relay.old` before the new one is put in place, which also works on Windows. The ComplyOS server only passes the manifest on, so even a compromised server cannot push an unsigned binary.

## Build and release

```sh
openssl genpkey -algorithm ed25519 -out relay-update-key.pem     # once; keep it offline
UPDATE_KEY=$(openssl pkey -in relay-update-key.pem -pubout -outform DER | tail -c 32 | base64) VERSION=1.0.0 agent/build.sh
node scripts/sign-relay-update.mjs 1.0.0 relay-update-key.pem https://downloads.example.com agent/dist/complyos-relay-* > manifest.json
```

The manifest lists one signed entry per platform. Set `RELAY_UPDATE_MANIFEST=/path/to/manifest.json` on the app, and each relay picks its own entry on its next cycle. Manifests from earlier versions are refused; sign them again with this script. Tests: `cd agent && go test ./...`.
