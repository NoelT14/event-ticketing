# Phase 10: Containerization

Status: **slices 1 and 2 done (2026-11-15, 2026-11-21).** Slices 3 to 5 are still the plan below.

Goal: the backend runs from one production image as two processes (API and worker), next to the
existing infrastructure in Compose, with health checks that tell alive from ready. The frontend gets
a production build. Nginx stays in Phase 11.

The spec lists concepts to explain before implementation (images and containers, layers, build
context, container DNS, liveness and readiness, partitions and consumers, and so on). Each slice
explains the ones it uses, in a few lines.

## 1. Already present

| Area | What exists |
|---|---|
| Infrastructure | `compose.yaml` runs Postgres, Redis, Kafka and Mailpit, ports on `127.0.0.1`, named volumes, healthchecks |
| Build | `nest build` writes `dist/main.js`; `start:prod` is `node dist/main` |
| Config | Every setting comes from env and is validated at boot. The `.env` file is optional for Nest, so a container can inject variables instead |
| Hosts | No hardcoded host in `src/`; all of them come from env |
| `NODE_ENV` | Nothing outside `src/config/` reads it, so `production` changes no behaviour of ours |
| Shutdown | `enableShutdownHooks()`; BullMQ workers and Kafka consumers close in `onModuleDestroy`, so a `SIGTERM` stops cleanly |
| Schedulers | All use `upsertJobScheduler` with fixed ids, so more than one process can register them safely |
| Kafka | `reservation-events` has 3 partitions, so at most 3 active consumers per group. Both consumers are idempotent (`jobId`, `inbox`) |
| Kafka on the HTTP path | None. Only the outbox relay and the two consumers use `KafkaService` |
| Native modules | `@node-rs/argon2` and librdkafka; both ship Linux glibc builds |
| Frontend | Calls `/api/v1` by relative path, reads no build-time variables; `npm run build` writes `frontend/dist` |

## 2. What is missing

1. ~~**No image.**~~ Closed by slice 1. No `Dockerfile` or `.dockerignore`. The local
   `node_modules` holds Windows builds of the native modules and must never enter the build context.
2. **One process does everything.** `AppModule` loads HTTP and all background work together:
   - `queue.module.ts`: maintenance worker, hourly token purge
   - `outbox.module.ts`: relay worker, relay every second, hourly purge
   - `reservation.module.ts`: expiry worker, sweep every minute, `reservation-expiry` consumer
   - `sales.module.ts`: `ticket-sales` consumer
   - `auth.module.ts`: password-reset worker
3. ~~**Kafka is unreachable from a container.**~~ Closed by slice 1. It advertises
   `127.0.0.1:9092`, so a container is told to connect to itself.
4. ~~**Migrations cannot run from the image.**~~ Closed by slice 2. `knex` and `dotenv` are
   devDependencies, and `knexfile.cjs` requires `../.env`.
5. **One health endpoint.** `GET /api/v1/health` checks Postgres and Redis. Nothing answers "is the
   process alive" without touching a dependency.
6. **`seed-admin.ts` boots the whole `AppModule`**, so while it runs it also starts every worker,
   scheduler and consumer.
7. ~~**`argon2` is in dependencies but nothing imports it.**~~ Closed by slice 1. A native module
   in the image for nothing.
8. **No production build path for the frontend** outside the host.

## 3. Decisions (to approve)

| # | Question | Proposal | Main alternative |
|---|---|---|---|
| D1 | How the split is expressed | Two entry files, `main.ts` (API) and `worker.ts`, with an API root module and a worker root module | One entry file and a role variable choosing what to load |
| D2 | Which process runs what | **Worker:** all BullMQ workers, all job schedulers, both Kafka consumers, the outbox relay. **API:** HTTP only; it writes outbox rows in its transactions and queues password-reset jobs | Schedulers in the API |
| D3 | Migrations in production | `knex` moves to dependencies; `knexfile.cjs` loads `../.env` only when it exists (Node's own `process.loadEnvFile`); a one-off `migrate` service from the same image, which API and worker wait for | A separate migration image without knex in the runtime one |
| D4 | Frontend before Nginx | `frontend/Dockerfile` with a build stage only; Phase 11 adds the Nginx stage that serves it. `npm run dev` on the host keeps working against the API container | Serve the files from Nest (new dependency) or `vite preview` (Vite says not for production) |
| D5 | Compose layout | An `app` profile in `compose.yaml` holding `migrate`, `api` and `worker`. Plain `docker compose up` stays exactly as today | A second Compose file merged at run time |
| D6 | Health checks | Keep `GET /api/v1/health` as readiness (unchanged); add `GET /api/v1/health/live`, which touches no dependency. The worker has no HTTP server; Compose restarts it when it exits | A small internal health port in the worker |
| D7 | Unused `argon2` | Remove it | Keep it |

D5 and D7 were approved and built in slice 1 (2026-11-15), D3 in slice 2 (2026-11-21). D1, D2, D4
and D6 are confirmed at the slice that needs them.

Effect of D2: the API never connects to Kafka, so a Kafka outage no longer delays API boot by about
three minutes. The delay moves to the worker, where nobody waits on it.

## 4. Steps

Each slice ends in something runnable, and is written here for review before any source changes.

**Slice 1: backend image, API in Compose. Done (2026-11-15).**

Built: `backend/Dockerfile`, `backend/.dockerignore`, the Kafka listeners and the `api` service in
`compose.yaml`, and `argon2` removed from `backend/package.json` (D7).

Decided in this slice, approved 2026-11-15:
- **Base `node:24.22.1-trixie-slim`.** Debian, so glibc: librdkafka ships `node-v137-linux-glibc`
  builds for x64 and arm64, and `@node-rs/argon2` has `-gnu` packages, so no compiler is needed.
  The newest 24.x older than two weeks (24.22.3 was three days old); the host runs 24.19.0, same LTS
  line. Alpine (musl) rejected; distroless left for Phase 12, since it has no shell to debug with.
- **Two stages, prune instead of a second `npm ci`.** Native binaries download once and the runtime
  gets the exact tree that was built. `NODE_ENV=production` is set on the prune command only; as an
  `ENV` it would make `npm ci` skip the devDependencies the build needs.
- **`package.json` is in the runtime image** because it carries `"type": "module"`; without it Node
  reads `dist/*.js` as CommonJS.
- **`.dockerignore` is an allowlist.** `node_modules` (Windows binaries), `dist`, `test`, `docs` and
  any `.env` stay out without being named. `src/**/*.spec.ts` is excluded so editing a test keeps
  the build layer cached.
- **Least privilege.** Files stay root-owned and the process runs as `node`, so it can read its code
  but not change it. Compose adds `read_only: true`, `cap_drop: [ALL]` and `no-new-privileges`.
- **npm, npx and corepack removed from the runtime.** Nothing calls them, and scanners stop
  reporting their tree. It does not shrink the image: the base layer keeps the files and the
  removal layer is 0 B. The yarn paths in that line are a no-op: the Node 24 image ships no yarn.
  Afterwards `/usr/local/bin` holds only `node`, its `nodejs` link and the entrypoint.
- **Two Kafka listeners.** A client reconnects to the address the broker advertises, and from a
  container `127.0.0.1` is the container itself. `HOST` advertises `127.0.0.1:${KAFKA_PORT}`;
  `DOCKER` advertises `kafka:29092` and is not published. Inter-broker traffic uses `DOCKER`. The
  Testcontainers setup has its own Kafka config and is untouched.
- **`api` on `127.0.0.1:3001`**, so `start:dev` keeps 3000 and both can run.
- **An explicit `environment:` list, not `env_file`.** The container gets the 27 variables the API
  validates, plus `NODE_ENV` from the image, and not `ADMIN_*`. Service names and container ports
  are fixed in Compose rather than read from `.env`, whose ports are host mappings.
- **No `container_name` on `api`** (Phase 11 runs two replicas) and **no restart policy** until
  Phase 12, so a crash shows instead of looping.
- **Exec-form `CMD`, no init process.** Node spawns no child processes; librdkafka uses threads.

Verified:
- Typecheck, lint, 101 unit tests and the build; the e2e suite, 26 files and 367 of 367 in 465 s.
- Image 342 MB: `node_modules` 107 MB, `dist` 453 kB, the rest is the base. The largest packages
  are `typeorm` and `@confluentinc`, 30 MB each.
- 15 of 17 devDependencies are absent. `dotenv` (required by `@nestjs/config`) and `@types/node`
  (through `@nestjs/jwt` and `@types/jsonwebtoken`) come in with production packages. Removing
  `argon2` dropped 6 packages from production and made 6 more dev-only, because it pulled in
  `cross-env` and the `cross-spawn` tree.
- Both native modules load in the image, `npm` is absent, and an unchanged rebuild is fully cached
  (same image id).
- The container answers health with 200 on 3001. PID 1 is `node dist/main.js`, `uid=1000`,
  `CapEff` is 0, and writes fail everywhere, `/tmp` included; nothing needed one.
- With the host process stopped, a reservation and its payment through the container: both outbox
  rows published with 0 attempts, the `expire-<id>` job in `bull:reservations:delayed`, a
  `ticket_type_sales` row and its inbox row. That is the whole chain over the `DOCKER` listener.
  Checked with curl; the browser path through the Vite proxy was not exercised.
- `docker compose stop api` took 1.2 s with exit code 0, and both consumer groups were `Empty` at
  once, so the consumers left instead of timing out.

Findings:
- **`docker compose down` skips services in a profile but removes their network.** The stopped
  `api` container kept the old network id, and the next `docker compose up -d api` failed with
  `network ... not found`. Run `docker compose down api` first; the compose header says so.
- **The base image's `ENTRYPOINT` is `docker-entrypoint.sh`**, which ends in `exec "$@"`, so Node
  still becomes PID 1. Nest's log prefix `[Nest] 1` shows it.
- **Exit code 0, not 143, after `SIGTERM`.** Nest removes its listeners after its hooks and re-sends
  the signal to itself (`process.kill` in `nest-application-context.js`). The kernel ignores a
  signal with no handler when it targets PID 1 of a namespace, so the process ends when its event
  loop empties. 137 would have meant `SIGKILL` after the grace period.
- **Host traffic reaches containers from the Docker gateway** (`172.21.0.1`). The host process
  appeared under that address in the consumer group list, and the rate limiter will see every host
  client as that one address. A Phase 11 problem.
- **With the host process and the container both running**, each consumer group had two members
  and split the 3 partitions 2 and 1. A killed member was evicted after about 10 s.
- Container logs are in UTC.

**Slice 2: migrations from the image. Done (2026-11-21).**

Built: `knex` moved to `dependencies` and `dotenv` removed; `knexfile.cjs` loads `../.env` with
`process.loadEnvFile` only when the file exists; `db/` and `knexfile.cjs` in the image; in
`compose.yaml` an `x-backend` block and a one-off `migrate` service that `api` waits for (D3).

Decided in this slice (M1 to M6 in the conversation), approved 2026-11-16:
- **Same image, `knex` in `dependencies`.** Migrations and the code that expects their schema ship
  under one tag. A separate migration target would need a second `node_modules` tree beside the
  pruned one. Cost: knex plus 18 packages only it pulled in; the image went from 342 to 345 MB.
- **A one-off service, not a step in the API's start.** With two API replicas (Phase 11), two
  migrators would race and Knex's lock would fail one of them; a long migration would delay every
  instance; and the API would need DDL rights. Phase 12 can give `migrate` a DDL user and the API a
  DML-only one.
- **`process.loadEnvFile` instead of `dotenv`.** Measured on Node 24: a variable already in the
  environment wins over the file, as with `dotenv`, and a missing file throws `ENOENT`, hence the
  `existsSync` guard. Both parsers read the 32 keys of the local `.env` identically. `dotenv` had
  no other direct user; it stays in `node_modules` only as a dependency of `@nestjs/config`.
- **The Knex CLI with the same arguments as `npm run db:up`**, through
  `node node_modules/knex/bin/cli.js`, since the image has no npm. One command in development and
  in the container, and no second script.
- **`db/` and `knexfile.cjs` are copied from the build context** into the runtime stage,
  root-owned like the rest.
- **`x-backend` holds what every backend service shares** (profile, build, image, `read_only`,
  `cap_drop`, `no-new-privileges`), merged with `<<: *backend`, so `migrate`, `api` and the
  slice 3 worker cannot drift apart. Every service using the image also declares its build, so
  `docker compose up -d migrate` alone never tries to pull `event-ticketing-backend` from a
  registry. `migrate` gets only the five `POSTGRES_*` variables.
- **Seeding the admin from the image moves to slice 3.** `seed-admin.ts` boots the whole
  `AppModule` and needs `ADMIN_*`, which the `api` service deliberately lacks.

Why a rerun is safe: Postgres has transactional DDL and Knex wraps each migration in its own
transaction. None of the 14 disables it, so a failed migration leaves no half-built schema, and
`knex_migrations_lock` refuses a second concurrent migrator.

Verified:
- Typecheck, `typecheck:db`, lint, 101 unit tests and the build; the e2e suite, 26 files and 367 of
  367 in 418 s. The tests migrate through `test/support/database.ts` and never read `knexfile.cjs`.
- On the host, `npm run db:status` reads `.env` through `loadEnvFile` and finds nothing pending.
- The image holds `db/` with 14 migrations and `knexfile.cjs`, the Knex CLI reports 3.3.0, both
  native modules load, and of the devDependencies only `@types/node` is present.
- Against the dev database, `migrate` exited 0 with `Already up to date`, and only then did `api`
  start (health 200).
- From zero, in a temporary `ticketing_fresh` database: `Batch 1 run: 14 migrations` with exit 0,
  a second run `Already up to date`, and the same table list as the dev database. The database was
  dropped afterwards.
- The gate, against a broken migrator: with `knex_migrations_lock` held, `migrate` exited 1 with
  `Migration table is already locked`, Compose stopped with `service "migrate" didn't complete
  successfully`, and `api` never started. After releasing the lock the same command started it.

Findings:
- **`npm install <pkg>` leaves an existing devDependency where it is.** Moving it takes
  `npm install -P`.
- **Host ports on `127.0.0.1` are shared by every Compose project on the machine.** Another
  project's Postgres held 5432, so `npm run db:status` reached that database; only a different
  password kept `db:up` from migrating it. Its containers were stopped for the verification and
  restarted afterwards.
- **A dependent of a failed service is created but not started.** `api` stayed in `Created`.
- **`migrate` belongs in the down command too.** Its stopped container keeps the old network id
  just like `api`'s, so the compose header now says `docker compose down api migrate`.
- **npm 11.19 in the image warns about install scripts outside `allowScripts`**, among them
  `@confluentinc/kafka-javascript`, whose script downloads librdkafka. They still run. If npm
  starts blocking them, the image would ship without the binary; the probe that loads both native
  modules catches it when the base image is bumped.
- **Compose builds the shared image once per service.** BuildKit dedupes the identical steps, so
  the second build costs nothing.

**Slice 3: API and worker split**
- Create `backend/src/worker.ts` and the two root modules (D1).
- Edit the five modules listed in section 2, item 2: background providers leave the HTTP modules.
- Edit `src/scripts/seed-admin.ts` to load only what it needs, then run it from the image as a
  one-off (moved here from slice 2).
- Edit `test/create-test-app.ts` to boot both halves, so suites keep their in-process workers.
- Edit `compose.yaml`: the `worker` service.
- Verify: the e2e suite is green; across the two containers a reservation expires, the outbox
  reaches Kafka, the sales view updates and a reset email lands in Mailpit; the API serves at once
  with Kafka stopped.

**Slice 4: alive and ready**
- Edit `src/health/health.controller.ts` (D6), `test/health.e2e-spec.ts`, and the public list in
  `test/security.e2e-spec.ts`.
- Edit `compose.yaml`: container healthchecks call readiness. Compose itself never restarts an
  unhealthy container; `live` is for a supervisor that would.
- Verify: with Postgres stopped, ready answers 503 and live 200.

**Slice 5: frontend production build**
- Create `frontend/Dockerfile` (build stage only, D4) and `frontend/.dockerignore`.
- Verify: the build stage produces the same `dist/` as a host build.

**Close**
- Update `CLAUDE.md` (environment rules, phase status), `README.md` (how to run the containers),
  the status table in `PROJECT_SPEC.md`, and trim this doc to what was built.

## 5. Risks

- `start:dev` and the `api` container can run together (ports 3000 and 3001). Until slice 3 both
  run every worker, scheduler and consumer against the same Redis and Kafka. That is safe because
  schedulers use fixed ids and consumer groups split partitions, and slice 1 observed it.
- ~~`env_file: .env` would hand every container all of `.env`~~, including `ADMIN_PASSWORD`, which
  the API never reads. Resolved in slice 1 by listing variables per service.
- `docker inspect` shows every injected variable in plain text, `JWT_SECRET` included. Secrets
  handling is Phase 12.
- Host ports on `127.0.0.1` are shared with other Compose projects. A conflict either keeps our
  infrastructure from starting or lets a host tool reach the other project's service; an
  authentication failure against a local port is the hint to check `docker ps`.
- Rollback stays manual, `migrate:rollback` through the same service, and the `role` migration's
  `down` is destructive (Phase 2). The migrator and the API share one database user. Both are
  Phase 12.
- Extra worker replicas beyond 3 sit idle for Kafka (3 partitions), though they still share BullMQ
  jobs.
