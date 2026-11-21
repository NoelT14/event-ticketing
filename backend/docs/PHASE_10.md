# Phase 10: Containerization

Status: **slices 1 to 5 done (2026-11-15, 2026-11-21).** The phase close below is what remains.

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
2. ~~**One process does everything.**~~ Closed by slice 3. `AppModule` loads HTTP and all
   background work together:
   - `queue.module.ts`: maintenance worker, hourly token purge
   - `outbox.module.ts`: relay worker, relay every second, hourly purge
   - `reservation.module.ts`: expiry worker, sweep every minute, `reservation-expiry` consumer
   - `sales.module.ts`: `ticket-sales` consumer
   - `auth.module.ts`: password-reset worker
3. ~~**Kafka is unreachable from a container.**~~ Closed by slice 1. It advertises
   `127.0.0.1:9092`, so a container is told to connect to itself.
4. ~~**Migrations cannot run from the image.**~~ Closed by slice 2. `knex` and `dotenv` are
   devDependencies, and `knexfile.cjs` requires `../.env`.
5. ~~**One health endpoint.**~~ Closed by slice 4. `GET /api/v1/health` checks Postgres and Redis.
   Nothing answers "is the process alive" without touching a dependency.
6. ~~**`seed-admin.ts` boots the whole `AppModule`**~~ Closed by slice 3. While it runs it also
   starts every worker, scheduler and consumer.
7. ~~**`argon2` is in dependencies but nothing imports it.**~~ Closed by slice 1. A native module
   in the image for nothing.
8. ~~**No production build path for the frontend**~~ Closed by slice 5. Outside the host.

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

D5 and D7 were approved and built in slice 1 (2026-11-15), D3 in slice 2 (2026-11-21), D1 (refined:
`main.ts` stays all-in-one) and D2 in slice 3 (2026-11-21), D6 in slice 4 (2026-11-21) for the API
only: the worker's half moves to Phase 12, and D4 in slice 5 (2026-11-21).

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

**Slice 3: API and worker split. Done (2026-11-21).**

Built: five background modules beside their feature modules, three root modules, two container
entry files, a static guard test, a minimal seed module, and the `worker` and `seed-admin` services.
`test/create-test-app.ts` is unchanged: it boots `AppModule`, which is both halves.

Decided in this slice (W1 to W7 in the conversation), approved 2026-11-21:
- **What is split is the trigger, not the logic.** `ReservationService`, `PasswordResetService`,
  `OutboxService` and `UsersService` serve both processes. The API holds what an HTTP request
  starts (controllers, guards, throttler, cache); the worker holds what a job, a clock or a Kafka
  message starts.
- **Background modules beside their feature modules; no class moved.** `MaintenanceModule` (from
  `QueueModule`, which keeps only the BullMQ root), `OutboxRelayModule` (from `OutboxModule`, which
  keeps only `OutboxService`), `ReservationExpiryModule` (processor, scheduler, consumer and queue,
  from `ReservationModule`), `TicketSalesModule` (the projector, from `SalesModule`) and
  `PasswordResetWorkerModule` (the processor; the queue stays in `AuthModule`, where the API adds to
  it). A processor finds its queue anywhere in the application: `@nestjs/bullmq` looks it up with
  `strict: false`.
- **Three roots.** `CoreModule` (configuration, database, BullMQ root); `ApiModule` (core plus
  Redis, cache, throttler, health, the HTTP modules, and the global pipe, filter and guard);
  `WorkerModule` (core plus the five background modules). `AppModule` imports both.
- **D1, refined: `main.ts` stays all-in-one** for `start:dev`, the e2e suite and the browser tests;
  the containers run `api.ts` and `worker.ts`. `main.ts` and `api.ts` share `startHttpServer`, so
  the API container boots exactly as development does. Rejected: `main.ts` as the API and two
  processes in development, because two Nest watchers delete each other's `dist/`, and the browser
  tests would need the worker too.
- **D2 as planned.** The worker runs the five BullMQ workers, the four job schedules, both
  consumers and the relay. The API writes outbox rows in its own transactions, queues
  password-reset jobs, and never imports `KafkaModule`.
- **One environment and one validation for both processes, for now** (`x-backend-env` in
  `compose.yaml`). Gap recorded: the worker receives `JWT_SECRET`, because `AuthModule`, needed for
  the purges, registers `JwtModule`; the API receives Kafka and SMTP settings it never uses.
  Closing it takes two validation classes and a lighter `AuthModule`.
- **`api` waits only for `migrate`, Postgres and Redis**; the worker also waits for Kafka and
  Mailpit.
- **`seed-admin.ts` boots `SeedModule`** (core, `UsersModule`, `PasswordService`) instead of
  `AppModule`, and runs from the image as `docker compose run --rm seed-admin`, in its own `seed`
  profile, with `ADMIN_*` added to the shared variables.

Verified:
- Typecheck, lint, 101 unit tests and the build. The e2e suite on the final code: 27 files, 372 of
  372 in 439 s (367 plus the split test's five cases).
- `test/process-split.e2e-spec.ts` is static: it walks the module declarations and opens no
  connection. The API reaches none of the 11 background classes and no `WorkerHost` or
  `KafkaEventConsumer` subclass; the worker reaches all 11; every root registers the entities its
  relations point to. Seen failing against a broken split (`SalesModule` back to its old imports,
  `MaintenanceModule` dropped from the worker) and against the real entity defect below.
- Containers, with `RESERVATION_TTL_MINUTES=1` for the run only: `migrate` exited 0; the API log
  mentions no Kafka, processor, consumer or schedule; both consumer groups have exactly one member,
  the worker (`172.21.0.6`), holding all 3 partitions.
- Through the API container, a reservation and a confirmation. The worker's relay published all
  three outbox rows with 0 attempts, its consumer queued `expire-<id>`, its projector raised the
  sales row from 1 to 2 tickets, and its processor sent the reset email, found in Mailpit. The held
  reservation expired 4 s after `expires_at`, its ticket came back (297 to 298), and
  `reservation.expired` was published.
- With Kafka stopped, a restarted API served after 3.8 s (176 s before the split). The worker
  logged broker failures and rejoined both groups about 15 s after Kafka came back, without a
  restart.
- `docker compose stop worker` took 0.9 s with exit code 0, and both groups were `Empty` at once.
- `docker compose run --rm seed-admin` ran `migrate` first, then printed `Promoted
  admin@example.com to ADMIN`, exit 0, and left no container.
- `node dist/main.js` on the host still boots both halves (health 200).

Findings:
- **An entity's relation target must be registered wherever the entity is.** `autoLoadEntities`
  registers only what the loaded modules' `forFeature` calls name. The worker loaded `User` and
  `TicketType` without `OrganizationModule` and `EventModule`, and TypeORM refused to start:
  `Entity metadata for User#organization was not found`. The e2e suite cannot see this, because
  `AppModule` loads everything. `UsersModule` now registers `Organization` and `ReservationModule`
  registers `Event`, and the split test checks the rule for every root.
- **A dependency in an inactive profile does not exist.** `docker compose run seed-admin` failed
  with `no such service: migrate`, because naming a service enables its own profile only.
  `migrate` is in both `app` and `seed`.
- **The worker connects to Kafka as `event-ticketing-api`.** `kafkaConfig.clientId` was fixed when
  there was one process, so the broker lists the worker under the API's name. Not changed here.
- **Availability read through the API lags the database by up to 10 s**, the event detail's cache
  TTL. Expected; the inventory checks read the database.
- The broken worker exited with code 1 after TypeORM's retries and, with no restart policy, stayed
  down where it could be seen.

**Slice 4: alive and ready. Done (2026-11-21).**

Built: `GET /api/v1/health/live`, a unit and an e2e case for it, its entry in the security suite's
public list, and a healthcheck on the `api` service.

The two questions:
- **Liveness, "is the process itself working?"**, answers while the process can and touches no
  dependency. Its reader is a supervisor that restarts what fails it. If it checked Postgres, a
  database outage would restart every API replica, which fixes nothing and adds load just as the
  database comes back.
- **Readiness, "can this instance take traffic?"**, is the existing `GET /api/v1/health`: Postgres
  down answers 503, Redis down answers 200 `degraded` (the Phase 5 decision).
- **Compose never restarts an unhealthy container**; `restart:` reacts only to an exit. Its readers
  of a healthcheck are `depends_on: service_healthy`, the wait option of `docker compose up` and
  `docker ps`, and all three ask "can it serve?". So the Compose healthcheck calls readiness, and
  liveness waits for a supervisor that reads it.

Decided in this slice (H1 to H6 in the conversation), approved 2026-11-21:
- **`/health` stays readiness, unchanged, and `/health/live` is added** (D6). Playwright's web
  server waits on `/health`, so it keeps its name.
- **Still hand-written, not `@nestjs/terminus`:** two dependencies and two endpoints in about ten
  lines.
- **The healthcheck lives in `compose.yaml` per service, not as a `HEALTHCHECK` in the image.** The
  same image runs the worker, `migrate` and `seed-admin`, which serve no HTTP; a `HEALTHCHECK` in
  the image would mark the worker unhealthy forever.
- **The check is `node -e` with `fetch`.** The slim image has no `curl`, and adding a package for
  one probe is not worth it.
- **No healthcheck on the worker, a correction to D6.** D6 had Compose restart the worker when it
  exits, but slice 1 left restart policies to Phase 12. The worker takes no traffic, so readiness
  means nothing for it, and nothing in Compose reads its liveness today. Its health moves to
  Phase 12 with the restart policy. Rejected for now: a heartbeat file (needs a `tmpfs` beside
  `read_only`) and a small HTTP port, both code for a signal no one reads yet.
- **Timings:** `interval: 10s`, `timeout: 3s`, `retries: 3`, so an API that cannot serve turns
  unhealthy in about 30 s; `start_period: 15s` with `start_interval: 1s`, so during start it is
  probed every second and the wait option does not sit out a full interval.

Verified:
- Typecheck, lint, 102 unit tests and the build; the e2e suite, 27 files and 373 of 373 in 435 s.
- Seen failing first: the security suite reported `GET /api/v1/health/live answered 200` before the
  route joined the public list, and the unit test failed (`expected "vi.fn()" to not be called`)
  against a `live()` that pinged the database.
- `docker compose up -d` with the wait option returned after 10 s, `migrate` included, with `api`
  healthy 6 s after it started; the worker shows no health state.
- With Postgres stopped, `/health` answered 503 and `/health/live` 200. Docker marked `api`
  unhealthy after 39 s (failing streak 3), and the process kept running: 0 restarts, the same start
  time. Liveness still answered 200.
- Postgres back: `api` healthy again after 11 s, the same process (`uptimeSeconds: 77`), its pool
  reconnected on its own. The worker rode out the outage without a restart.

**Slice 5: frontend production build. Done (2026-11-21).**

Built: `frontend/Dockerfile` with a `build` stage (`npm ci`, then `npm run build`, which is
`tsc -b && vite build`) and a `dist` stage `FROM scratch` holding only the built files, and an
allowlist `frontend/.dockerignore`.

Decided in this slice (D4), approved 2026-11-21:
- **Build only; nothing serves the files before Phase 11.** Nginx is Phase 11; the Vite proxy
  exists only in the dev server, so without a proxy the browser cannot reach `/api` on the same
  origin; `vite preview` is not a production server; and a Node static server would be a new
  dependency for nothing. Phase 11 adds a `FROM nginx` stage that copies this `dist`.
- **A `dist` stage `FROM scratch`**, so BuildKit's `local` exporter can write exactly the built
  files to the host for comparison.
- **The same base image as the backend**, `node:24.22.1-trixie-slim`.
- **`playwright.config.ts` and `e2e/` are in the build context**, because `tsconfig.node.json`
  includes them and `tsc -b` checks them. Without them the image would type-check less than the
  host and pass a build the host fails. Only the `build` stage sees them.
- **Configuration is fixed at build time, and there is none.** Vite inlines `import.meta.env` into
  the bundle; the frontend reads no `VITE_` variable and calls the API by the relative `/api`, so
  one `dist` works in every environment. A `VITE_API_URL` added later would make the image
  environment-specific.
- **Why the allowlist matters here:** Vite 8 builds with rolldown and lightningcss, both native.
  The local `node_modules` holds their `win32-x64-msvc` builds; the lockfile has the
  `linux-x64-gnu` and `linux-arm64-gnu` ones, which `npm ci` in the image picks.

Verified:
- The image build took 22 s with no npm warnings: no frontend package runs an install script on
  Linux (`fsevents` is macOS only, and Playwright downloads no browsers on install).
- The exported `dist` is byte-identical to a host build (sha256 of all four files), although the
  image runs Node 24.22.1 and the host 24.19.0: 373 kB in all, no source maps, no `.env`.
- Seen failing: a temporary file with a type error made the image build stop at `error TS2322`
  with exit code 1.
- `npm audit` finds nothing in the packages that end up in `dist` (react, react-dom,
  react-router).
- D4's other half, the Vite dev server on the host in front of the API container
  (`API_TARGET=http://localhost:3001`): `/` served `index.html`, `/api/v1/health` came from the
  container, and register, login (the refresh cookie arrived `HttpOnly; Secure; SameSite=Strict`
  through the proxy) and `/auth/me` all passed. This is the browser path slice 1 left unexercised,
  driven with curl, not a browser.

Findings:
- **The two high `npm audit` advisories in `frontend/`** (open since Phase 8) are in build and dev
  tools, not in `dist`. The six on `vite` 8.2.0 to 8.2.3 concern the dev server (`launch-editor`
  on Windows, custom middleware, `server.fs`), which this project runs on the host; the one on
  `source-map-js` is a denial of service when processing source maps. Fixed from `vite` 8.2.4;
  not bumped in this slice.
- **Stopping a backgrounded `npx vite` left Vite running**: `npx` starts it as a child process, and
  stopping the wrapper did not stop the child, which kept port 5173 until it was ended by its pid.

**Close**
- Update `CLAUDE.md` (environment rules, phase status), `README.md` (how to run the containers),
  the status table in `PROJECT_SPEC.md`, and trim this doc to what was built.

## 5. Risks

- `start:dev` (all-in-one) and the containers can run together (ports 3000 and 3001). The dev
  process and the worker container then share jobs and partitions, which schedulers with fixed ids
  and consumer groups make safe; slice 1 observed it.
- Two processes hold two connection pools: 2 × `DB_POOL_MAX` is 20 of Postgres's default 100, and
  Phase 11's second API replica makes it 30.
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
