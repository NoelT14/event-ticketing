# Phase 12: CI/CD and VPS deployment

Status: **plan, waiting for approval (2026-11-23).** Nothing below is implemented.

Goal: every push to `main` is linted, tested and built by CI; the images go to a registry; and the
same commit is deployed to one free VPS behind a real domain with Let's Encrypt, migrations run once
per deploy, health-gated, with a rollback, restart policies, rotated logs and nightly backups.

```
GitHub (push to main)
  └─ Actions: lint · typecheck · unit · e2e (Testcontainers) · build
       └─ arm64 images → ghcr.io/<owner>/event-ticketing-{backend,web}:<sha>
            └─ ssh deploy@VPS: deploy.sh <sha>  → pull · migrate once · up --wait · rollback on failure

VPS (Oracle Cloud Always Free, Ampere A1, Ubuntu 24.04, arm64)
  :80/:443 ─ Nginx (Let's Encrypt, HSTS) ─ API ×2 ─┐
                                        worker ────┴─ Postgres · Redis · Kafka   (no published ports)
             certbot (renewals) · backup (nightly pg_dump)
```

## 1. Concepts, as this project meets them

- **Environments.** Development (the host plus the dev Compose stack), CI (throwaway containers per
  run) and production (the VPS). **Staging** is a production copy for trying a release before
  users see it; with one free VM there is none. CI's e2e suite on real Postgres, Redis and Kafka,
  and the production Compose file run locally, stand in for it.
- **Environment variables and secrets.** Configuration that differs per environment is injected,
  never baked into images or committed. Secrets (database password, `JWT_SECRET`, SMTP password)
  live in one file on the server, readable only by the deploy user. GitHub holds only what CI needs
  to reach the server.
- **CI/CD responsibilities.** CI proves a commit is sound (lint, types, tests, build) and turns it
  into immutable images tagged by commit. CD moves exactly those images to the server; nothing is
  built there.
- **Migrations once per deploy.** The one-off `migrate` service (Phase 10) runs once, before the new
  API starts, never by each replica. Migrations must be backward-compatible with the code still
  running (expand, deploy, then contract in a later release), because rollback redeploys old code
  against the new schema; down migrations are never run automatically.
- **Health checks and rollback.** A deploy is done only when the API reports ready and the worker
  is alive; otherwise the previous image tag is redeployed.
- **Persistent storage and backups.** Data lives in named volumes on the VM's disk. A volume is not
  a backup: a nightly `pg_dump` is, and only once a restore has been tried. Redis and Kafka are not
  backed up: Postgres is the source of truth (the outbox, the inbox, the sales read model).
- **Logging.** Containers log to stdout; Docker keeps the logs, rotated so they cannot fill the
  disk.
- **Restart behaviour.** `restart: unless-stopped` brings a crashed process back. Compose still
  never restarts an unhealthy one (Phase 10), so health checks gate deploys rather than heal.

## 2. Found before planning

| Area | Finding |
|---|---|
| Repository | No remote: the code exists only on this machine. CI needs it on GitHub |
| GitHub Actions | Standard GitHub-hosted runners are free in public repositories; on the Free plan private ones draw on a $12 monthly credit; Linux arm64 2-core is a standard runner (billing page). Artifact and Packages storage on Free: 500 MB, shared |
| Oracle Cloud | Confirmed 2026-11-29 (Always Free page and the console's limits): A1 is **2 OCPUs and 12 GB in total**, not the older 4/24; 200 GB block storage. Existing Free Tier tenancy in Milan (one availability domain); the old project's micro VM and network removed. Creating A1 at 2/12 and at 1/6 both failed with "Out of capacity"; the form is saved as the Resource Manager stack `event-ticketing` to retry with one Apply. Its first Apply created the network (` event-ticketing-vcn`, `event-ticketing-subnet`, internet gateway, default route), so a retry launches only the instance, which the stack creates with `assign_public_ip = false`: an ephemeral public IP is added on its VNIC afterwards |
| Architecture | The server will be arm64. Phase 10 already checked arm64 builds exist for librdkafka, `@node-rs/argon2`, rolldown and lightningcss |
| Mail | `mail.service.ts` sends plain SMTP without credentials (`// Phase 12 adds the provider's TLS and credentials`) |
| Image names | GHCR names must be lowercase; the GitHub owner name has capitals, so CI lowercases it |

## 3. Decisions (to approve)

- **P1. VPS: Oracle Cloud Always Free, an Ampere A1 instance (arm64), Ubuntu 24.04 LTS.** The only
  free offer large enough for Postgres, Redis, Kafka and three Node processes; the 1 GB free
  machines elsewhere are not. **You** create the account (it asks for identity and a card) and the
  instance.
- **P2. GitHub, public repository.** Free CI including arm64 runners, public images in GHCR pulled
  by the server without credentials, and a visible portfolio. Before the first push, the whole
  history is scanned for secrets. **You** create the empty repository (or let me create it with
  `gh`). Alternative: private, which spends the monthly credit and runs into the 500 MB storage.
- **P3. Images built by CI natively on an arm64 runner, for `linux/arm64` only, tagged with the
  commit SHA, pushed to GHCR.** Alternative: building on the server, which puts build tools and
  build time on production.
- **P4. One environment, production, with CI as the gate.** No staging VM.
- **P5. A free DuckDNS subdomain (`<name>.duckdns.org`) and Let's Encrypt through certbot**, issued
  once standalone, renewed through Nginx's webroot; HSTS turned on there. **You** pick the name and
  keep the DuckDNS token.
- **P6. A separate `deploy/compose.prod.yaml`**, not an override of `compose.yaml`: images by tag
  and never built, no published infrastructure ports (only 80 and 443), no Mailpit, restart
  policies, log rotation, and `certbot` and `backup` services. Overriding the dev file would need
  `!reset` on ports and dependencies; a plain file is easier to read. CI validates it.
- **P7. One Nginx template for both environments**, rendered at start by the image's own `envsubst`
  step: server name, the HTTPS port in redirects, certificate paths. HSTS comes from a snippet only
  production mounts. `conf.d` becomes a tmpfs, since the filesystem is read-only.
- **P8. Secrets in `/opt/event-ticketing/.env` on the server** (mode 600, owned by `deploy`),
  generated there once. GitHub stores only the deploy SSH key, the host and its `known_hosts` line.
  Alternative: Docker secrets as files, which needs `_FILE` support in the config code.
- **P9. Deploys from CI over SSH** on every green push to `main`: copy `compose.prod.yaml` and
  `deploy.sh`, then `deploy.sh <sha>` pulls, runs `migrate` once, starts with `up --wait`, records
  the tag, and on failure redeploys the previous tag.
- **P10. `restart: unless-stopped` on every long-running service, and a heartbeat healthcheck on the
  worker**: it writes a timestamp to `/tmp` every 15 s and the check fails past 60 s. This closes
  D6's worker half from Phase 10, so a deploy can wait for the worker too.
- **P11. Nightly `pg_dump -Fc` by a `backup` container**, 7 kept in their own volume, and one
  restore drill. An off-site copy (Oracle Object Storage) is a later step: until it exists, losing
  the VM loses the data.
- **P12. Docker `json-file` logs rotated at 10 MB × 3 per container**; structured logs and
  monitoring stay in the operations track.
- **P13. Email in production through Brevo's free SMTP (300 a day)**, with single-sender
  verification, so no domain records are needed. Code: optional `SMTP_USER` and `SMTP_PASSWORD`,
  and `SMTP_REQUIRE_TLS` for STARTTLS. **You** create the account.
- **P14. Server hardening:** a `deploy` user with an SSH key, password and root logins off, a
  firewall open on 22, 80 and 443 only (and Oracle's own security list and image rules opened to
  match), unattended security upgrades. Docker's published ports bypass `ufw`, which is one more
  reason only Nginx publishes anything.

## 4. Slices

### Slice 1: the repository on GitHub

1. Scan the whole history for secrets: `.env` never committed, no private keys, no real passwords
   or JWT secrets in any revision (`git log --all -p` searched for the values in the local `.env`
   and for key headers).
2. You create an empty public repository; `git remote add origin`, push `main`.
3. Verify: the repository shows the code; no secret in it.

**Identity, done 2026-11-29.** All 48 commits carried the owner's company address as author and
committer, from the global git config. Before anything was pushed, `git filter-branch
--env-filter` rewrote author and committer on every ref to NoelT14's GitHub noreply address, so
the public history shows no real email; verified by comparing each new commit with its original
(tree, both dates, message, mapped parents: all equal). The 18 commit IDs cited in `CLAUDE.md` and
the phase docs were moved to the new IDs in `45ec8bd`, the global git config now holds only that
identity, and the old objects were pruned.

**Pushed 2026-11-29** to `github.com/NoelT14/event-ticketing` (public), `main` only. Verified: the
remote `main` equals local `45ec8bd`; GitHub's API lists 46 commits, every author and committer the
noreply address, all linked to NoelT14. The secret scan before it was clean (no `.env`, key or
certificate file in any revision; none of the local `.env` secret values in any file or commit
message; no token-shaped strings). The pre-rewrite backup bundle was then deleted.

### Slice 2: CI

**Done 2026-11-29**, committed as `6319411` (workflow) and `08d946f` (test fix). Rests on P4: one
environment, CI as the gate. `.github/workflows/ci.yml` runs two jobs on `ubuntu-24.04` for every
push to `main` and every pull request: `backend` runs `npm ci`, lint, `typecheck`, `typecheck:db`,
the unit tests, the build and the e2e suite; `frontend` runs `npm ci`, lint and the build.

Why it looks like this:

- **Triggers.** Every push to `main` and every pull request. A pull request from a fork runs with a
  read-only token and no secrets, and GitHub holds a first-time contributor's run until the owner
  approves it.
- **`permissions: contents: read`.** The job's token can read the code and nothing else. Slice 3
  grants `packages: write` to the image job alone.
- **Actions pinned by commit SHA, the version in a comment.** A tag is a movable pointer: whoever
  controls an action's repository can point `v7` at new code, which is how the
  `tj-actions/changed-files` compromise (March 2025) put a secret-dumping script into thousands of
  workflows overnight. A SHA cannot be moved. Both actions are GitHub's own; the pinned releases
  are v7.0.1 (2026-07-20) and v7.1.0 (2026-10-08), and v7's changes are internal (ESM, fork-safety
  checks): no input used here changed.
- **`persist-credentials: false`.** By default checkout leaves the job token in `.git/config`.
  `npm ci` then runs dependencies' install scripts (the librdkafka download among them), and any
  of them could read it.
- **Node from `.nvmrc`**, which says `24`, so CI takes the newest 24.x while the image pins
  24.22.1. Accepted: CI checks the line we develop on, and the image is what ships.
- **One backend job, cheapest steps first.** A lint error fails in about a minute instead of after
  the e2e suite. A separate e2e job would run in parallel but install everything twice; not worth
  it before the durations are measured.
- **`timeout-minutes`.** The default is 6 hours, so a container that never becomes ready would
  hold the runner that long. 30 is about twice the slowest local e2e run.
- **The e2e suite runs unchanged.** `test/global-setup.ts` reaches its containers on
  `127.0.0.1`, which on a Linux runner is where Docker publishes them, and nothing reads `.env`.
  Docker Desktop's `"ip"` setting is a concern of the Windows host only. Images come from Docker
  Hub without a login; if pulls are ever throttled, the fix is a read-only Docker Hub token.
- **Not in CI yet.** The Playwright browser tests, which still start against the development stack
  (open since Phase 9). The production Compose check moves to slice 4, where
  `deploy/compose.prod.yaml` is created.
- **Pushing straight to `main` stays allowed.** The gate is that the image job (slice 3) and the
  deploy (slice 6) `need` these jobs, so a red commit is never built into an image or deployed.

**Found on the first run.** Run 46290495938 (`6319411`): `frontend` green in 20 s; `backend` green
through the build, then 375 of 376 e2e tests passed and one failed: `test/cache.e2e-spec.ts >
stampede > lets one caller recompute and the rest ride along` with `read ECONNRESET`. The
application is not at fault; the test harness has a race. The test app is only `init()`ed, never
listening (`test/create-test-app.ts`). Given a server that is not listening, supertest 7.2.2 starts
it for the request and closes it when that request ends (`lib/test.js`, `serverAddress` and `end`).
The stampede sends 50 requests at once: the first one starts the server, and when it finishes,
`server.close()` runs while the rest are still waiting to be accepted, so the kernel resets them.
The Windows host happens to accept all 50 first; the faster Linux runner does not. No other test
sends concurrent requests to an unlistened server; `http-races.e2e-spec.ts` already listens once and
targets the URL, which is the fix: the test now calls `app.listen(0, '127.0.0.1')` once and sends
the 50 requests to `app.getUrl()`.

Verified:

- **The broken version, seen failing:** run 46290495938 above.
- **The fix, three times on the same commit:** run 46291535378 (`08d946f`), attempts 1 to 3 all
  green. `backend` took 172 s, 165 s and 169 s with the e2e suite included; `frontend` 20 s, 11 s
  and 16 s. The e2e suite takes about two minutes on the runner, against 402 s on the Windows host.
- **The gate, seen failing:** draft pull request #1 broke one unit assertion. `backend` failed at
  `npm test` after 32 s (`expected 'created_at' to be 'createdAt'`), the build and e2e steps were
  skipped, `frontend` stayed green. Closed unmerged, branch deleted; `main` never saw it.
- **Tooling:** GitHub CLI 2.106.0, logged in as NoelT14. Job logs need a login even on a public
  repository; the anonymous API answers "Must have admin rights to Repository".

### Slice 3: arm64 images in GHCR

**Proposed 2026-11-29, waiting for review.** Rests on P3: images built by CI natively on arm64,
tagged with the commit SHA, pushed to GHCR.

A third job in `.github/workflows/ci.yml`:

```yaml
  images:
    needs: [backend, frontend]
    runs-on: ubuntu-24.04-arm
    timeout-minutes: 30
    permissions:
      contents: read
      packages: write
    env:
      BACKEND_IMAGE: ghcr.io/noelt14/event-ticketing-backend:${{ github.sha }}
      WEB_IMAGE: ghcr.io/noelt14/event-ticketing-web:${{ github.sha }}
      SOURCE: https://github.com/${{ github.repository }}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - run: >
          docker build backend
          --label "org.opencontainers.image.source=$SOURCE"
          --label "org.opencontainers.image.revision=$GITHUB_SHA"
          --tag "$BACKEND_IMAGE"
      - run: >
          docker build frontend --target web
          --label "org.opencontainers.image.source=$SOURCE"
          --label "org.opencontainers.image.revision=$GITHUB_SHA"
          --tag "$WEB_IMAGE"
      # The arm64 native modules must load before anything is published.
      - run: |
          docker run --rm --entrypoint node "$BACKEND_IMAGE" -e '
            if (process.arch !== "arm64") throw new Error(`built for ${process.arch}`);
            const kafka = require("@confluentinc/kafka-javascript");
            require("@node-rs/argon2").hashSync("probe");
            console.log("native ok:", process.arch, "librdkafka", kafka.librdkafkaVersion);
          '
      - if: github.event_name == 'push'
        env:
          REGISTRY_TOKEN: ${{ secrets.GITHUB_TOKEN }}
        run: echo "$REGISTRY_TOKEN" | docker login ghcr.io --username "$GITHUB_ACTOR" --password-stdin
      - if: github.event_name == 'push'
        run: |
          docker push "$BACKEND_IMAGE"
          docker push "$WEB_IMAGE"
```

Why it looks like this:

- **Built on an arm64 machine, not emulated.** `ubuntu-24.04-arm` is a GitHub-hosted Arm runner,
  generally available and free in public repositories, with Docker 28, Buildx and Compose
  installed. Building there means `npm ci` installs the real Linux arm64 binaries of librdkafka,
  argon2, rolldown and lightningcss, exactly what the Oracle server runs. Cross-building from x64
  would need QEMU emulation, which is several times slower and can hide architecture bugs.
- **Plain `docker build`, no Docker actions.** On a native runner one platform needs no Buildx
  setup, and Docker 28 builds with BuildKit by default. `docker/setup-buildx-action`,
  `docker/build-push-action` and `docker/login-action` would be three more third-party actions to
  pin and trust, for features not used yet (multi-platform, a layer cache, attestations). If the
  build time hurts, a cache is the first thing to add.
- **`needs: [backend, frontend]`.** An image exists only for a commit that passed every check.
  Slice 4 adds its Compose check to this list.
- **The tag is the full commit SHA, and nothing else.** It is immutable: the image named
  `...:<sha>` is always exactly that commit's code, so a deploy and a rollback name precisely what
  they run. No `latest`, which means "whatever was pushed last" and cannot be rolled back to.
- **The owner is written in lowercase.** GHCR refuses capitals and the account is `NoelT14`; a
  constant is clearer than computing it.
- **`packages: write` on this job only.** The other jobs keep a read-only token. On a pull request
  the push steps are skipped, so a pull request builds and probes but never publishes; a pull
  request from a fork gets a read-only token anyway.
- **The two `org.opencontainers.image` labels.** `source` connects each package to this
  repository on GitHub, and `revision` records the commit inside the image, so `docker inspect` on
  the server answers "what code is this?" without trusting the tag.
- **The probe.** Both images build natively, so the frontend's native tools are proven by its
  build succeeding. The backend's native modules only load at run time: the probe checks the
  architecture, loads the Kafka client (librdkafka) and hashes with argon2 inside the built
  image, before anything is published. The web image is not started here: its Nginx needs a
  certificate and the `api` host, which slice 4 provides.
- **The login token** is the job's own `GITHUB_TOKEN`, valid only while the job runs. It goes in
  through stdin, never on the command line where it would show in the process list.

After the first push, **you** make both packages public (GitHub, your profile, **Packages**, each
package, **Package settings**, **Change visibility**), so the server pulls without credentials.
Public packages have no storage limit.

Verify:

1. Push: `images` green after `backend` and `frontend`; its log shows
   `native ok: arm64 librdkafka 2.16.0`.
2. GHCR holds both images under the commit SHA, for `linux/arm64`, with the two labels
   (`docker buildx imagetools inspect`).
3. Once public, an anonymous pull works: a token from `ghcr.io/token` with no credentials, then
   the manifest read with it.
4. Seen failing: a throwaway pull request deletes argon2's arm64 binding from the runtime image;
   `images` must go red at the probe. Closed unmerged, branch deleted.

### Slice 4: production configuration, run locally first

1. **`deploy/compose.prod.yaml`** (new): the services of `compose.yaml` minus Mailpit and the
   published infrastructure ports; Kafka with a single internal listener; images
   `ghcr.io/${IMAGE_OWNER}/event-ticketing-*:${IMAGE_TAG}`; `restart: unless-stopped` and
   `json-file` rotation through an `x-restart` block; `web` on host 80 and 443 with the
   Let's Encrypt and webroot volumes; and the `certbot` and `backup` services of slices 5 and 7.
   The `backup` and `certbot` definitions are written out in those slices.
2. **`deploy/env.example`** (new, committed, no real values): every variable the production file
   needs (`DOMAIN`, `IMAGE_OWNER`, `IMAGE_TAG`, Postgres, `JWT_SECRET`, SMTP, `LETSENCRYPT_EMAIL`),
   used by CI's `validate` job and as the template for the server's `.env`.
3. **The Nginx template (P7).** `frontend/nginx/templates/default.conf.template` replaces
   `default.conf`, with `${SERVER_NAME}`, `${HTTPS_PORT_SUFFIX}` (`:8443` in development, empty in
   production), `${SSL_CERTIFICATE}` and `${SSL_CERTIFICATE_KEY}`; the port-80 server answers
   `/.well-known/acme-challenge/` from `/var/www/certbot` before redirecting; the HTTPS server ends
   with `include /etc/nginx/snippets/extra/*.conf;`, where production mounts `hsts.conf`:

   ```nginx
   add_header Strict-Transport-Security "max-age=31536000" always;
   ```

   The image's entrypoint substitutes only variables that are set, so Nginx's own `$request_uri`
   and friends are untouched. The development `web` service gets the four variables and a tmpfs on
   `/etc/nginx/conf.d`.
4. **The worker heartbeat (P10).** In `backend/src/worker.ts`:

   ```ts
   // Liveness for the container healthcheck: proves the event loop still turns.
   setInterval(() => {
     writeFile('/tmp/worker-heartbeat', String(Date.now())).catch((error: unknown) => {
       Logger.error(error instanceof Error ? error.message : String(error), 'Heartbeat');
     });
   }, 15_000);
   ```

   and on the `worker` service (both Compose files), with a `/tmp` tmpfs:

   ```yaml
       healthcheck:
         test: ["CMD", "node", "-e", "const t = Number(require('node:fs').readFileSync('/tmp/worker-heartbeat', 'utf8')); process.exit(Date.now() - t < 60000 ? 0 : 1)"]
         interval: 15s
         timeout: 3s
         retries: 3
         start_period: 30s
   ```

5. **SMTP credentials (P13).** `env.validation.ts` gains optional `SMTP_USER`, `SMTP_PASSWORD`
   (both or neither) and `SMTP_REQUIRE_TLS` (boolean, default false); `mail.config.ts` exposes them;
   `mail.service.ts` passes `auth` when they are set and `requireTLS` when asked, so a provider
   that offers STARTTLS on 587 can never be used in clear. Unit tests for the validation and an e2e
   case that Mailpit still works without credentials.
6. Verify: the production file run locally with `DOMAIN=localhost`, the development certificate in
   the Let's Encrypt paths and images from slice 3; the worker turns healthy and turns unhealthy
   when its heartbeat stops; logs rotate (a container's `docker inspect` shows the log options);
   typecheck, lint, unit and e2e.

### Slice 5: the VPS

What **you** do: create the instance (Ampere A1, Ubuntu 24.04, your SSH public key), reserve its
public IP, open TCP 80 and 443 in its subnet's security list, and point `<name>.duckdns.org` at the
IP.

What `deploy/provision.sh` (new, run once as the `ubuntu` user with `sudo`) does:
- `apt-get` upgrade, then Docker Engine and the Compose plugin from Docker's own repository;
- a `deploy` user in the `docker` group (equivalent to root on that machine, recorded as such),
  with the CI deploy key in `authorized_keys`;
- `/etc/ssh/sshd_config.d/90-hardening.conf`: `PasswordAuthentication no`,
  `KbdInteractiveAuthentication no`, `PermitRootLogin no`;
- the image's `iptables` rules opened for 80 and 443 (Oracle's Ubuntu images reject everything but
  22 by default) and saved;
- `unattended-upgrades` for security updates;
- `/opt/event-ticketing` owned by `deploy`.

In `compose.prod.yaml`, renewals through Nginx's webroot:

```yaml
  certbot:
    <<: *restart
    image: certbot/certbot:<pinned at the slice>
    volumes:
      - letsencrypt:/etc/letsencrypt
      - certbot-webroot:/var/www/certbot
    # Tries twice a day; certbot renews only within 30 days of expiry.
    entrypoint: ["/bin/sh", "-c", "trap exit TERM; while :; do certbot renew --webroot -w /var/www/certbot --quiet; sleep 12h & wait $${!}; done"]
```

Nginx reads a renewed certificate only on reload, and the image's entrypoint renders the template
only when the command is `nginx`, so the reload comes from outside: a daily cron entry for `deploy`
runs `docker exec event-ticketing-web-1 nginx -s reload`.

Then, once by hand: the server's `.env` from `env.example` with generated secrets
(`openssl rand -base64 48`), the first certificate with certbot in standalone mode before Nginx
starts, `seed-admin`, and the first `deploy.sh`.

Verify: `https://<name>.duckdns.org` serves the app with a trusted certificate and HSTS; from
outside, only 22, 80 and 443 answer (Postgres, Redis and Kafka do not); password SSH is refused;
`systemctl` shows unattended upgrades enabled.

### Slice 6: continuous deployment and rollback

`deploy/deploy.sh` (new; copied by CI on every deploy):

```bash
#!/usr/bin/env bash
# Deploys one image tag; if it does not come up healthy, puts the previous tag back.
set -euo pipefail
cd /opt/event-ticketing
tag="$1"
previous="$(cat .deployed 2>/dev/null || true)"

compose() { IMAGE_TAG="$1" docker compose -f compose.prod.yaml --env-file .env "${@:2}"; }

deploy() {
  compose "$1" pull migrate api worker web
  compose "$1" run --rm migrate
  compose "$1" up -d --wait --wait-timeout 180 api worker web
}

if deploy "$tag"; then
  echo "$tag" > .deployed
  echo "deployed $tag"
else
  echo "deploy of $tag failed" >&2
  if [ -n "$previous" ] && deploy "$previous"; then
    echo "rolled back to $previous" >&2
  fi
  exit 1
fi
```

A `deploy` job in `ci.yml`, after `images`, only for pushes to `main`, in a GitHub environment
`production` with `concurrency: production` so two deploys never overlap:

```yaml
  deploy:
    needs: images
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    runs-on: ubuntu-24.04
    environment: production
    concurrency: production
    steps:
      - uses: actions/checkout@v5
      - run: |
          install -m 700 -d ~/.ssh
          printf '%s\n' "${{ secrets.DEPLOY_SSH_KEY }}" > ~/.ssh/id_ed25519
          chmod 600 ~/.ssh/id_ed25519
          printf '%s\n' "${{ secrets.DEPLOY_KNOWN_HOSTS }}" > ~/.ssh/known_hosts
      - run: scp deploy/compose.prod.yaml deploy/deploy.sh "deploy@${{ secrets.DEPLOY_HOST }}:/opt/event-ticketing/"
      - run: ssh "deploy@${{ secrets.DEPLOY_HOST }}" "bash /opt/event-ticketing/deploy.sh ${{ github.sha }}"
```

`DEPLOY_KNOWN_HOSTS` pins the server's host key, so CI never trusts a server it has not seen.

Verify: a harmless change pushed to `main` reaches the server by itself; a commit whose API cannot
start (a deliberately broken readiness) fails the job and leaves the previous tag serving; the
`.deployed` file names the live tag.

### Slice 7: backups and a restore drill

In `compose.prod.yaml`:

```yaml
  backup:
    <<: *restart
    image: postgres:17
    depends_on:
      postgres:
        condition: service_healthy
    environment:
      PGHOST: postgres
      PGUSER: ${POSTGRES_USER}
      PGPASSWORD: ${POSTGRES_PASSWORD}
      PGDATABASE: ${POSTGRES_DB}
    volumes:
      - backups:/backups
    # One custom-format dump a day; the seven newest are kept.
    entrypoint: ["/bin/sh", "-c"]
    command:
      - |
        while true; do
          pg_dump -Fc -f "/backups/ticketing-$$(date +%F).dump" && ls -1t /backups/*.dump | tail -n +8 | xargs -r rm --
          sleep 86400
        done
```

Verify: a dump appears on the first run; `pg_restore` into a throwaway database gives the same row
counts as the live one; an eighth dump removes the oldest.

### Close

`CLAUDE.md` (environment rules, deployment, phase status), `README.md` (how to deploy, how to roll
back, how to restore), `PROJECT_SPEC.md`, and this doc trimmed to code only.

## 5. Risks

- **The free VM.** Oracle's Always Free capacity is sometimes unavailable in a region, and idle
  instances can be reclaimed; the offer must be confirmed at sign-up.
- **Going public.** Anything ever committed becomes visible; the history scan in slice 1 is the
  gate. `.env` and the development key have always been ignored.
- **Docker bypasses `ufw` for published ports.** Only Nginx publishes; a future `ports:` on Postgres
  would be on the internet whatever `ufw` says.
- **The `docker` group is root on the VM.** The deploy key is a root key in practice; it lives only
  in GitHub's secrets and is used only by the deploy job.
- **Rollback does not undo migrations.** Only backward-compatible migrations may ship.
- **Backups stay on the same VM until an off-site copy exists.**
- **Let's Encrypt's rate limits** apply to the shared `duckdns.org` domain's subdomains
  separately; repeated failed issuance during setup is the realistic way to hit them, so the first
  issuance uses the staging endpoint once.
- **The e2e suite takes 8 to 13 minutes in CI**, so a deploy follows a push by roughly a quarter of
  an hour.
