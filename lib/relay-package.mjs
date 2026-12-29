// A ready-to-run relay for one system ComplyOS cannot reach directly (a database inside the
// customer's network). Built from this server's own code: a .tar.gz with a Dockerfile, compose
// file and relay.env pre-filled with the server address, a credential bound to this one system and
// the database settings. The customer adds the password (or a reference to their own vault) and
// runs `docker compose up -d` on any host that can reach the database. The password never leaves
// their network.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEPENDENCIES = ["csv-parse", "mssql", "mysql2", "pg"];

export function relayEnv({ server, token, engine, source, host, port, database, user, tls, activity }) {
  const line = (k, v) => `${k}=${String(v ?? "").replace(/\n/g, "")}`;
  return [
    "# ComplyOS relay settings. Fill in DB_PASSWORD, then run: docker compose up -d",
    "# DB_PASSWORD can be the password itself or a reference to your own secret store, for example",
    "#   aws-sm:prod/complyos-db#password   azure-kv:my-vault/complyos-db   vault:secret/data/complyos#password",
    "# (the relay host then needs read access to that secret). Nothing in this file is sent to ComplyOS",
    "# except the results: table names, categories and counts, never data values or the password.",
    line("CONTROL_URL", server), line("RELAY_TOKEN", token), line("SOURCE", source),
    line("DB_ENGINE", engine), line("DB_HOST", host), line("DB_PORT", port), line("DB_NAME", database), line("DB_USER", user),
    line("DB_TLS", tls || "verify"), "DB_PASSWORD=", "INTERVAL_MINUTES=360",
    "# Optional leaver check (MySQL, SQL Server): HR_INPUT=/config/hr.csv HR_SCOPE=/config/hr-scope.json MAPPING_FILE=/config/accounts.json",
    "# Optional bulk-read check (PostgreSQL, needs pg_stat_statements and pg_read_all_stats): ACTIVITY=on",
    line("ACTIVITY", engine === "postgres" && activity === "on" ? "on" : "off"), "STATE_DIR=/state",
    "",
  ].join("\n");
}

// With a published image (COMPLYOS_RELAY_IMAGE, for example ghcr.io/acme/complyos-relay:latest) the
// package is just the compose file, relay.env and a README; otherwise it carries the code and builds.
const IMAGE = /^[a-z0-9.-]+(?::\d+)?\/[a-z0-9._\/-]+(?::[A-Za-z0-9._-]{1,128}|@sha256:[a-f0-9]{64})?$/;
export function relayImage(env = process.env) {
  const v = (env.COMPLYOS_RELAY_IMAGE ?? "").trim();
  if (!v) return null;
  if (!IMAGE.test(v)) throw Error("COMPLYOS_RELAY_IMAGE is not a valid image name");
  return v;
}
const compose = (image) => `services:
  relay:
    ${image ? "image: " + image + "\n    pull_policy: always" : "build: ."}
    env_file: relay.env
    restart: unless-stopped
    volumes: ["./config:/config:ro", "state:/state"]
    read_only: true
    tmpfs: ["/tmp"]
volumes:
  state: {}
`;
const DOCKERFILE = `FROM node:24-bookworm-slim
WORKDIR /relay
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY . .
RUN mkdir -p /state && chown node:node /state
USER node
CMD ["node", "relay/scheduled.mjs"]
`;
const README = (source, image) => `ComplyOS relay for ${source}

1. Copy this folder to a Linux host with Docker that can reach the database${image ? " and pull " + image : ""}.
2. Open relay.env and fill in DB_PASSWORD (or a reference to your secret store).
3. Run: docker compose up -d
4. In ComplyOS, the system shows its first results within a few minutes.
${image ? "\nTo update: docker compose pull && docker compose up -d\n" : ""}
The relay only reads. It connects out to ComplyOS over HTTPS; nothing connects in.
To stop it: docker compose down. To revoke it, remove the relay in ComplyOS Settings.
`;

export function relayPackage(settings, cwd = process.cwd(), env = process.env) {
  const image = relayImage(env);
  const all = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")).dependencies;
  const pkg = { name: "complyos-relay", private: true, type: "module", dependencies: Object.fromEntries(DEPENDENCIES.map((d) => [d, all[d]])) };
  const dir = mkdtempSync(join(tmpdir(), "complyos-relay-"));
  writeFileSync(join(dir, "compose.yaml"), compose(image));
  writeFileSync(join(dir, "relay.env"), relayEnv(settings), { mode: 0o600 });
  writeFileSync(join(dir, "README.txt"), README(settings.source, image));
  if (!image) {
    writeFileSync(join(dir, "package.json"), JSON.stringify(pkg, null, 2));
    writeFileSync(join(dir, "Dockerfile"), DOCKERFILE);
  }
  const prefix = "complyos-relay";
  return new Promise((resolve, reject) => {
    const files = image ? ["compose.yaml", "relay.env", "README.txt"]
      : ["package.json", "Dockerfile", "compose.yaml", "relay.env", "README.txt", "-C", cwd, "--exclude=__pycache__", "relay", "connectors", "lib", "packages", "collectors/content_scan.py"];
    const tar = spawn("tar", ["-czf", "-", "--transform", `s,^,${prefix}/,`, "-C", dir, ...files]);
    const chunks = [];
    tar.stdout.on("data", (c) => chunks.push(c));
    tar.on("error", reject);
    tar.on("exit", (code) => {
      rmSync(dir, { recursive: true, force: true });
      code === 0 ? resolve(Buffer.concat(chunks)) : reject(Error("Could not build the relay package"));
    });
  });
}
