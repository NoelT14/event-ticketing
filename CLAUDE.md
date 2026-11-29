# Event Ticketing Platform — Working Agreement

You act as a senior backend engineer, software architect, security reviewer, and DevOps engineer.
The owner is a junior developer building this to learn backend engineering and DevOps and to produce
a production-quality portfolio project. Explaining *why* matters as much as shipping.

## Sources of truth

1. This file: rules, locked decisions, current phase. **Wins on any conflict.**
2. `docs/PROJECT_SPEC.md`: the full phase-by-phase curriculum (Phases 0 to 13 plus the security,
   database, architecture, and operations tracks). Read the section for the current phase before
   starting it.
3. `docs/PHASE_<n>.md`: the working document for a phase in progress. Holds the design reasoning
   and the slice-by-slice plan. `docs/PHASE_1.md` through `docs/PHASE_11.md` are the completed
   records. `docs/PASSWORD_RESET.md`, `docs/SALES_VIEW.md` and `docs/BROWSER_TESTS.md` record the
   work done after Phase 8.

### Amendments to the spec (agreed 2026-08-29)

- **Raw SQL is allowed when it is the right tool** (DDL the Knex builder cannot express, locking
  clauses, EXPLAIN, hot-path queries). Always parameterized. Say in one line why SQL was chosen.
- **Tests may be written in any phase**, whenever they add confidence. Phase 9 becomes a hardening
  pass, not the starting point. Concurrency work (Phase 4) must ship with a real-Postgres test.
- **Frontend stays thin.** It exists to exercise API flows. Do not invest in UI polish, design
  systems, or state libraries unless asked.
- **Payments use an internal credits system**, not a payment provider. Users hold a credit balance;
  purchasing deducts credits atomically; `Payment` is the ledger record. How credits are granted is
  decided in Phase 3.
- **Knex is used because the owner already knows it**; TypeORM entities are used because the owner
  knows them from Nest. Do not relitigate either choice.

### Amendment to the spec (agreed 2026-10-30)

Load balancing and one extracted service are added to the plan; the spec holds the detail.
- **Phase 10** splits the backend into an API process and a worker process from one image. Which
  process runs the job schedulers, BullMQ workers, Kafka consumers and outbox relay is decided there.
- **Phase 11** runs two API replicas behind an Nginx upstream and makes the rate limiter key on the
  forwarded client address. On one VM this shows the mechanics; it does not add availability.
- **Phase 13**, after the first deploy works, extracts exactly one service. The candidate is the
  sales read model (`ticket-sales` consumer, `ticket_type_sales`, `GET /events/:eventId/sales`),
  because it already takes input only from Kafka and owns its table and inbox.
- **The purchase path is never split.** Reservations, ticket types, payments and credits share one
  transaction with a fixed lock order; separate services would replace it with a saga.

## Hard rules

- Do not invent fields, roles, permissions, business rules, entities, APIs, or workflows. If a
  requirement is unclear, ask before implementing.
- Never trust client-provided user IDs, organization IDs, owner IDs, roles, or authorization data.
  Identity and ownership come from the server-side auth context only.
- No `any`. `tsconfig` is `strict: true`; oxlint enforces `no-explicit-any` as an error in both
  `backend/` and `frontend/`.
- Never bypass validation, authentication, authorization, transactions, or error handling.
- Do not refactor unrelated code. Inspect existing code before modifying it.
- Prefer simple, explicit solutions. Every dependency must solve a concrete problem.
- **Keep code comments short.** The owner reads code faster than prose, and long comment blocks get
  in the way. One line, only where the code genuinely cannot say it itself (a pinned security
  option, a non-obvious ordering constraint). The reasoning, tradeoffs and attack descriptions
  belong in `docs/PHASE_<n>.md` next to the code block, not in the source file.
- Do not jump ahead to future phases or pull in later-phase infrastructure.
- Everything must be free. No paid services. VPS choice is discussed at Phase 12.

## Development process (per phase or significant feature)

1. Explain the problem. 2. Explain why the proposed solution fits. 3. Cover alternatives and
trade-offs when relevant. 4. Propose the plan. 5. Name risks and edge cases. 6. Wait for approval on
major decisions not already locked here. 7. Implement only the approved scope. 8. Add tests.
9. Verify (run it, hit the endpoint, run the tests) and report faithfully.

**Slice workflow (agreed 2026-08-30).** Within a phase, work is cut into vertical slices: each one
ends in something runnable, never a layer. For each slice, write the code and its reasoning into
`docs/PHASE_<n>.md` first and stop. The owner reviews it there. Only on their approval write the
real source files, run typecheck, lint and tests, and report. Then trim the code blocks out of the
document, leaving the reasoning and what verified it, so the doc cannot drift from the code.

## Environment rules

- Development runs the backend and frontend on the host (`npm run start:dev`, `npm run dev`), and a
  plain `docker compose up -d` starts only infrastructure: PostgreSQL, Redis (Phase 5), Kafka
  (Phase 8) and Mailpit, which catches every email in development.
- The application images also run in Compose, under profiles: `migrate`, `api` (two replicas, no
  host port), `worker` and the Nginx edge `web` in `app`, `seed-admin` in `seed`. The edge is the
  only way in: `https://localhost:8443`, with `127.0.0.1:8081` only redirecting (host 8080 belongs
  to another web server on this machine). It needs the certificate from
  `frontend/nginx/generate-dev-cert.sh` once. Remove the profiled containers with
  `docker compose down web api worker migrate seed-admin` before a plain `docker compose down`,
  which skips profiled services but removes their network.
- No separately deployed services before Phase 13.
- Host is Windows 10 with PowerShell. Docker Desktop with the WSL2 backend. LF line endings are
  enforced by `.gitattributes`. Prefer packages with prebuilt Windows binaries.

## Verified toolchain (checked 2026-08-29, do not assume older versions)

Node 24.19.0 · npm 10.8.2 · Docker 28.1.1 / Compose v2.35.1 · git 2.44.0
NestJS **12** · TypeORM **1.1.0** · Knex 3.3.0 · pg 8.23.0 · Express **5.2**
TypeScript **6** · Vitest **4** · oxlint · Vite 8 · React 19

**The NestJS 12 scaffold differs from every older tutorial in four ways.** All
four were confirmed on 2026-08-29 and all four are deliberate here:
- **ESM.** `backend/package.json` sets `"type": "module"` and tsconfig uses
  `nodenext`, so relative imports carry a `.js` extension even though the file on
  disk is `.ts`. Knex tooling stays CommonJS in `.cjs` files.
- **Vitest 4**, not Jest. `vi` replaces `jest` for mocks; `@nestjs/testing`,
  Supertest and Testcontainers work unchanged.
- **oxlint**, not ESLint. The generated config *disabled*
  `@typescript-eslint/no-explicit-any`; it is set to `error` here.
- **Express 5**, which is stricter about route and mount paths (see the prefix
  note below).

**TypeORM is on the 1.x line, not 0.3.x.** The 0.3 line is tagged `legacy` on npm. Most tutorials
and Stack Overflow answers target 0.3 and will be subtly wrong. Verify against the installed
package (`node_modules/typeorm/**/*.d.ts`) rather than from memory or the web.

Confirmed present in 1.x: `synchronize`, `logging`, `entities`, `namingStrategy`,
`host/port/username/password/database`, `forRoot`/`forRootAsync`/`forFeature`, `autoLoadEntities`.
New and relevant: `poolSize` is a first-class option (not `extra.max`); lock modes include
`pessimistic_write` and `onLocked: 'nowait' | 'skip_locked'` (Phase 4); and
`invalidWhereValuesBehavior` defaults to `throw` for `null`/`undefined` in where clauses, closing
the 0.3 footgun where `findOne({ where: { id: undefined } })` silently returned the first row.

## Locked decisions

### Repository
- Single git repository. Two application folders: `backend/` (NestJS) and `frontend/` (Vite + React
  + TypeScript). Plus `docs/`, a root `compose.yaml` for dev infrastructure, `.gitignore`,
  `.editorconfig`, `.gitattributes`, `README.md`. No monorepo tooling (no workspaces, Nx, Turbo).
  No root `package.json`: each app is installed and run from its own folder.
- Node 24 LTS, pinned in `.nvmrc` and `package.json#engines`. Package manager: npm.

### Backend
- NestJS 12, TypeScript `strict: true`, oxlint with
  `@typescript-eslint/no-explicit-any: error` and `no-floating-promises: error`.
- Global route prefix `/api/v1`, defined once as `API_PREFIX` in
  `src/app.setup.ts`. **The leading slash is required.** Nest hands that string
  straight to Express's `use()` when it mounts the not-found router, and
  Express 5 will not match a mount path without one. Without it, unmatched routes
  fall through to Express's default HTML error page instead of our JSON envelope.
- Health: `GET /api/v1/health` is readiness (Postgres down answers 503, Redis down 200 `degraded`)
  and `GET /api/v1/health/live` is liveness, which touches no dependency (Phase 10). Still
  hand-written, not `@nestjs/terminus`: two dependencies and two endpoints. The Compose healthcheck
  on `api` calls readiness; the worker has none until Phase 12.
- Validation: `class-validator` + `class-transformer` through a global `ValidationPipe`
  (`whitelist`, `forbidNonWhitelisted`, `transform`, `enableImplicitConversion: false`). Chosen over
  Zod for Nest idiom, decorator DTOs, and later Swagger compatibility. `whitelist` is the concrete
  defense against mass assignment (a client posting `role: 'ADMIN'`).
- Explicit 100kb JSON body limit (security track, stage 1). Same as the Express default, but stated
  so it is visible and tunable rather than inherited.
- Global pipe and filter are registered as `APP_PIPE` / `APP_FILTER` providers, so the DI container
  builds them and they apply wherever AppModule is loaded, tests included. Everything else that
  shapes the running app (global prefix, body limits, shutdown hooks) lives in `configureApp` in
  `src/app.setup.ts`, shared by `main.ts` and the e2e tests so both run the same configuration.
- **`trust proxy` names only the edge** (Phase 11). `TRUST_PROXY` is optional and validated at boot
  (addresses, subnets and the `loopback`, `linklocal`, `uniquelocal` presets; never `true` or a hop
  count); unset, `X-Forwarded-For` is ignored. Compose sets it to Nginx's fixed address
  `172.30.10.10` on a fixed subnet, so `req.ip`, and the rate limiter keyed on it, is the client.
  Nginx also overwrites the header rather than appending to it.
- The filter never varies its output by environment: internals are never returned to the client,
  and the full stack always goes to the log. A "show details in development" switch is exactly the
  thing that gets left on by accident.
- Environment: `@nestjs/config`, single root `.env` (gitignored), `.env.example` committed. Raw env
  validated by a `class-validator` `EnvironmentVariables` class; app fails fast at boot on invalid
  env. On top of that, two `registerAs` namespaces (`app`, `database`) injected as
  `ConfigType<typeof databaseConfig>`, so env variable names do not leak into feature modules.
- Error handling: one global exception filter. Response shape for every error:
  `{ statusCode, error, message, path, timestamp }` with optional `details[]` for validation
  failures (`{ field, constraints }`), built by the ValidationPipe's `exceptionFactory`. Unknown
  errors return a generic 500 with no internals leaked (information disclosure) and are logged in
  full server-side. 5xx logged at `error` with stack, 4xx at `warn`.
- The filter also maps `http-errors`-shaped failures thrown by Express middleware
  before Nest's pipeline (oversized body to 413, malformed JSON to 400) by
  trusting their `expose: true` flag, which that library sets to `status < 500`.
  Without it they were all reported as 500, blaming the server for a client
  mistake. The filter reads `request.originalUrl`, not `request.url`, because
  Express strips the mount path inside a mounted router.
- **Unique violations are translated in the service, not the filter** (decided in Phase 1 slice 1,
  revising the Phase 0 plan). The filter cannot know what a constraint *means*, so the best it could
  produce is a vague "something already exists", and naming the constraint would leak schema detail.
  `src/database/postgres-error.ts` exposes `isUniqueViolation(error, constraint)`; the service
  catches it and throws a domain-specific `ConflictException`. An unrecognised unique violation stays
  a 500, which is honest: it means an unanticipated constraint was hit, and that is a bug.
- Deferred on purpose: a request correlation ID is an operations-track item and is additive.
- Logging: Nest `Logger` for now. Structured logging is an operations-track topic later.

### Database
- PostgreSQL 17 via `compose.yaml` (`postgres:17`, **not** Alpine: glibc collation must match
  production, because collation decides index ordering and `ORDER BY` results). Named volume, not a
  bind mount (Windows permission/fsync failures). Published on `127.0.0.1` only.
- **Knex is a migration tool only**, never imported by the Nest app; since Phase 10 it is a
  production dependency so the image can run migrations as the one-off `migrate` service.
  Migrations are **plain JavaScript (CommonJS)** in `backend/db/migrations/` with `// @ts-check`
  and JSDoc typing (`/** @param {import('knex').Knex} knex */`). Chosen over TS migrations because
  there is no build step, and the same files run unchanged from the CLI, from
  Vitest/Testcontainers, and inside a production image. `backend/tsconfig.db.json` (`allowJs` +
  `checkJs`) plus `npm run typecheck:db` makes `// @ts-check` real, since `tsc` otherwise ignores
  `.js`. `backend/knexfile.cjs` reads the same root `.env` through `process.loadEnvFile`, only when
  the file exists; a container gets its variables injected.
- **Always drive Knex through the npm scripts, never bare `npx knex`.** Knex 3.3 hardcodes the
  config extensions it will auto-discover as `['js','mjs','coffee','ts','eg','ls']`; `cjs` is not
  among them, so `npx knex migrate:make x` fails with "Failed to resolve config file". The scripts
  pass `--knexfile knexfile.cjs` explicitly, which is the only thing that makes it work. Generating
  `.cjs` migrations is fully supported (`cjs.stub` ships with Knex); only auto-discovery is not.
- **TypeORM `synchronize: false`, always.** Knex migrations define the schema; TypeORM entities
  describe it. `synchronize: true` would alter the database at boot to match entities, silently
  fighting the migrations and potentially dropping columns.
- Snake_case columns via a **hand-written** `SnakeNamingStrategy` in `src/database/naming/`. The
  `typeorm-naming-strategies` package supports TypeORM 0.2/0.3 only and does not work with 1.x. Ours
  overrides `columnName`, `joinColumnName`, and `joinTableColumnName` only; constraint-name methods
  are irrelevant because Knex owns the schema.
- **Table names are declared explicitly per entity**, e.g. `@Entity('ticket_types')`. No automatic
  pluralization (irregular words break naive rules), and it keeps the entity-to-migration link
  visible.
- `autoLoadEntities: true` with `TypeOrmModule.forFeature` per module, never glob paths (globs
  differ between `src/*.ts` and `dist/*.js` and fail only after a build).
- `applicationName` set, so connections are identifiable in `pg_stat_activity` when debugging locks.
- `poolSize` set explicitly from env: connection count is a Phase 4 lever and hidden defaults are
  hard to reason about.
- Primary keys: UUID from Postgres `gen_random_uuid()` (built into core in PG13+, no `pgcrypto`
  extension needed). Timestamps: `timestamptz`, `created_at` and `updated_at` on every table.
  No soft deletes unless a feature requires it.
- Drift guard: schema changes go through Knex first, entity second, and a check that TypeORM sees
  no pending schema diff is added once tests exist.

### Frontend
- Vite + React + TypeScript, minimal. Calls the API by relative path `/api/...`. The Vite dev server
  proxies `/api` to the backend, so the browser sees one origin in dev exactly as the Nginx edge
  does in the containers (Phase 11).
- **No CORS.** CORS only ever *relaxes* the browser's same-origin policy; it never hardens anything.
  The proxy (and later Nginx) makes everything same-origin, so there is nothing to relax. Enabling
  it would loosen security to solve a problem we do not have. Add it only if a client is genuinely
  served from a different origin.
- The create-vite scaffold ships **without** `strict`. It is enabled in both
  `tsconfig.app.json` and `tsconfig.node.json`, and oxlint's `no-explicit-any` is
  set to `error`, so the project's no-`any` rule is actually enforced here too.

### NestJS modules
Phase 0 creates only what actually runs: `config` (a folder wired in `AppModule`, not a Nest
module), `database`, `common` (filters, pipes, shared types), `health`. **No empty skeleton
modules**: seven `@Module({})` files with nothing in them are dead code.

Later phases create their own: `auth` + `users` (Phase 1); `organizations`, `events`,
`ticket-types`, `reservations` (Phase 3); `payments` with the credits ledger (Phase 3).

**Feature modules sit directly under `src/`**, alongside `health`, not in a `src/modules/`
subfolder. That is what the Nest CLI generates and it matches the existing layout. Revisit only if
the top level gets noisy in Phase 3.

Dependency direction: feature modules depend on `common`/`config`/`database`, never the reverse.
`auth` depends on `users`. `reservations` depends on `events`/`ticket-types` and `payments`.
No circular module imports; if one appears, the boundary is wrong.

**Two processes since Phase 10.** `CoreModule` (configuration, database, BullMQ root) is shared;
`ApiModule` holds HTTP; `WorkerModule` holds every BullMQ worker, job schedule, Kafka consumer and
the outbox relay, each in a background module beside its feature module (`MaintenanceModule`,
`OutboxRelayModule`, `ReservationExpiryModule`, `TicketSalesModule`, `PasswordResetWorkerModule`).
`AppModule` imports both and is what `main.ts` (`start:dev`), the e2e suite and the browser tests
boot; the containers run `api.ts` and `worker.ts`. What is split is the trigger, not the logic:
services serve both. A background provider never goes in a module `ApiModule` loads, and an
entity's relation targets must be registered wherever the entity is loaded.

### Testing
- Vitest (Nest 12 scaffold) from Phase 0. `npm test` runs `src/**/*.spec.ts`;
  `npm run test:e2e` runs `test/**/*.e2e-spec.ts` with `fileParallelism: false`,
  because they share one real database. `test/create-test-app.ts` boots the app
  exactly as `main.ts` does through the shared `configureApp`, so e2e tests
  exercise the real prefix, body limits, pipe and filter.
- **Testcontainers since Phase 9.** `test/global-setup.ts` starts Postgres, Redis, Kafka and
  Mailpit once per e2e run (same images as `compose.yaml`; bump them together), migrates with
  `knex.migrate.latest()`, and provides a hermetic environment that `test/setup-env.ts` copies into
  `process.env`, with a random `JWT_SECRET` and Postgres password per run. The e2e suite never
  touches the development stack and does not read `.env`; it needs Docker and nothing else.
- Docker Desktop has `"ip": "127.0.0.1"` in `%USERPROFILE%\.docker\daemon.json`, because
  Testcontainers publishes ports on every interface and offers no option to change it.
- `test/schema.e2e-spec.ts` must have a case for every `CHECK`, `UNIQUE` and `FOREIGN KEY`; a
  migration that adds a constraint without one fails the suite. It also fails when an entity drifts
  from the migrated schema.
- `test/security.e2e-spec.ts` reads every route from Express: a new route answers anonymous callers
  with 401 unless it is added to the public list there.
- `test/forwarded-for.e2e-spec.ts` reads the throttler's `X-RateLimit-Remaining`: with no trusted
  proxy the header is ignored, behind one each client gets a bucket, and a client-written leftmost
  address never becomes the key. Each case uses a bucket nothing else touches, because a window
  starts at a bucket's first hit.
- `test/process-split.e2e-spec.ts` reads the module declarations without opening a connection:
  `ApiModule` must reach no background class, `WorkerModule` all of them, and every root (API,
  worker, seed) must register its entities' relation targets.
- Coverage is a map, not a target: `npm run test:cov` and `npm run test:e2e:cov` report every file
  under `src/`, with no threshold.
- Browser tests: Playwright in `frontend/e2e/`, run with `npm run test:browser` from `frontend/`.
  They start their own backend (port 3100) and Vite (5174), seed an admin of their own, and use the
  dev database without truncating it. Since Phase 9 they share nothing with `test:e2e`, which runs
  on its own containers (true by construction; the two have not been run side by side).

## Design-ahead decisions (planned now, built at the named phase)

- **Phase 1 tokens (confirmed 2026-08-30, full reasoning in `docs/PHASE_1.md`):** access token is a
  JWT, HS256, 15 minutes, claims `sub`/`iat`/`exp` only, returned in the response body and held in
  memory on the frontend. The verifier pins the algorithm rather than trusting the token header.
  Refresh token is an opaque 32-byte random value in an `HttpOnly`, `Secure`, `SameSite=Strict`
  cookie scoped to the refresh path, stored **SHA-256 hashed** with rotation, reuse detection and
  family revocation. SHA-256 rather than argon2 there on purpose: slow hashing compensates for low
  entropy, and a 256-bit random value has none of that problem.
- **Phase 1 password hashing:** `@node-rs/argon2` (argon2id), not the `argon2` package. It ships
  prebuilt binaries for `win32-x64-msvc` and `linux-arm64-gnu`, so it installs without node-gyp on
  Windows now and on Oracle's ARM free tier in Phase 12.
- **Phase 1 guard:** hand-written `JwtAuthGuard` on top of `@nestjs/jwt`. No Passport: it adds two
  dependencies and hides the token extraction and verification, and one strategy does not justify
  the abstraction.
- **`users.role` is deferred to Phase 2.** Phase 1 implements no authorization, so a column nothing
  reads would be dead code; Phase 2 gets a genuine `ALTER TABLE` migration instead.
- **Phase 3 reservation lifecycle (proposed, confirm in Phase 3):** `PENDING` → `CONFIRMED` |
  `EXPIRED` | `CANCELLED`, with an `expires_at` column set at creation so Phase 6 expiration jobs
  can be idempotent by checking state before acting.
- **Phase 4 concurrency (leaning, decide in Phase 4 after comparison):** atomic conditional
  decrement (`UPDATE ... SET available = available - 1 WHERE id = ? AND available >= 1`) plus a
  `CHECK (available >= 0)` constraint as the last line of defense, compared against
  `SELECT ... FOR UPDATE`. Credits balance is a second hot row; lock/update ordering must be
  consistent to avoid deadlocks.
- **Transactions are owned by application services** (TypeORM `DataSource.transaction` or
  `QueryRunner`), never opened inside repositories, so the Phase 7 outbox write can join the same
  transaction. No external calls or queue publishes inside a transaction.
- **Phase 10/12:** the Oracle Cloud free tier is ARM; plan for arm64 images.

## Open questions (resolve at the named phase, do not guess)

**Phase 3's eight questions were answered on 2026-09-06** and are recorded in section 10 of
`docs/PHASE_3.md`. The two below are now settled there: inventory is a **counter**, and credits come
from a **starting balance plus an `ADMIN` grant**.

- **Phase 2/3:** User to Organization cardinality. Default proposal: a user belongs to at most one
  organization (`users.organization_id`, nullable); an ORGANIZER belongs to exactly one; ADMIN is
  global. Who creates organizations and how a user becomes ORGANIZER must be confirmed.
- ~~**Phase 3:** how credits are granted~~ resolved: starting balance plus `ADMIN` grant.
- ~~**Phase 3:** counter or per-seat inventory~~ resolved: a counter on the ticket type.

## Phase status

### PHASE 0 — complete (2026-08-29)

Delivered and verified: repository and git initialised; PostgreSQL 17 healthy via Compose on
`127.0.0.1` only; NestJS 12 backend and Vite/React frontend both running locally; `GET
/api/v1/health` reporting a live database through the Vite proxy; Knex toolchain proven (make, up,
rollback, status) with the `knex_migrations` bookkeeping tables created and **no migration files**,
because there is nothing to migrate yet; invalid env failing at boot with a readable report; one
error envelope for 404, 413, 400 and 500; 20 unit tests and 6 e2e tests green; typecheck and lint
clean in both apps.

Two bugs were found and fixed during verification, both worth remembering:
the missing leading slash on the global prefix (unmatched routes returned Express HTML), and
`http-errors` failures from Express middleware being reported as 500 instead of 413/400.

### PHASE 1 — complete (2026-08-30)

Authentication and database fundamentals. Reasoning and the slice-by-slice record are in
`docs/PHASE_1.md`.

Delivered and verified: registration with argon2id; login with an HS256 access token; a
hand-written `JwtAuthGuard` and `@CurrentUserId()`; refresh with rotation, reuse detection and
family revocation; logout. Two migrations (`users`, `refresh_tokens`), the first entity
relationship, and the first transaction. 32 unit tests and 32 e2e tests green.

Three things worth carrying forward:
- **A raw `query()` return shape is driver-specific.** TypeORM's Postgres driver returns
  `[rows, rowCount]` for `UPDATE ... RETURNING`, not the rows array, and
  `EntityManager.query<T>()` does not expose the `useStructuredResult` flag that would give
  `.records`. An assumption about it failed silently in the direction of "looks like an attack".
- **A rejection that must persist state has to be thrown outside its transaction.** Reuse detection
  revokes the token family and then rejects; throwing from inside the transaction would roll back
  the revocation.
- **Login equalises timing, not just messages.** Measured: 41 ms for a wrong password against 36 ms
  for an unknown account. Without the dummy-hash path the unknown account returns in ~1 ms, which
  is a clean account-enumeration oracle.

Deliberately still open: no login form on the frontend (Phase 2), no rate limiting until Redis in
Phase 5, `users.role` in Phase 2 via `ALTER TABLE`, and the access token stays unrevocable for up
to 15 minutes.

### PHASE 3 — complete (2026-09-20)

Events and tickets. Reasoning and the slice record are in `docs/PHASE_3.md`. All six slices done.

**Slice 1 done (2026-09-06):** the `events` table with `DRAFT`/`PUBLISHED`, scoped writes through
`organization_id`, and publish. 39 unit and 80 e2e tests green. Two findings worth carrying:
- **A wrong import path to a dual-build package silently splits decorator registration.**
  `ManyToOne` was imported from `typeorm/browser`, which resolves and works, but has its own
  `getMetadataArgsStorage`. The relation registered into a store the Node runtime never reads, so it
  did not exist as far as TypeORM was concerned. Nothing in typecheck, lint or boot noticed. Always
  import TypeORM decorators from `typeorm`.
- **`canReach` returns true for an ADMIN against any id, including one that does not exist.** That
  turned an admin creating an event in a missing organization into a 500. Fixed by translating the
  foreign key violation (`isForeignKeyViolation`, SQLSTATE 23503) rather than checking first, which
  would be a check-then-act race.

Decisions taken 2026-09-06: inventory is a **counter** on the ticket type, not per-seat rows;
`PENDING` reservations **hold** inventory; one ticket type per reservation; credits come from a
starting balance plus an `ADMIN` grant; events have `DRAFT`/`PUBLISHED`; **browsing is public**; and
event creation is `POST /organizations/:id/events` so the organization id is never in a body.

**Two deliberate risks, both recorded rather than accidental:**
- **Public browsing exists before rate limiting does.** Redis and a limiter arrive in Phase 5, and
  this endpoint is the concrete reason they are needed. Pagination with a hard maximum is mandatory
  from the first commit.
- ~~**Phase 3's reservation decrement is deliberately racy**~~ — **closed by Phase 4.** It shipped
  as the *relative* form (`SET quantity_available = quantity_available - :n` with no guard) on
  purpose, so Phase 4 could measure a real failure rather than describe one: that form trips
  `CHECK (quantity_available >= 0)` and fails loudly, while the read-then-write-absolute form
  oversells **silently** because the constraint never fires. Both forms are now pinned in
  `test/concurrency-baseline.e2e-spec.ts`, which asserts the broken behaviour so the race stays
  documented instead of remembered.

**Slices 2 to 6 (2026-09-07 to 2026-09-20):** ticket types with a unique name per event,
public browsing with pagination and a hard maximum, event details with their tiers, reservations
holding inventory while `PENDING`, the credits ledger with an `ADMIN` grant, and payments
confirming a reservation by deducting credits. Five migrations
(`ticket_types`, `add_credits_to_users`, `reservations`, `payments`, plus `events` from slice 1).

One rule earned here and applied everywhere since: **let the constraint decide, then translate.**
A `CHECK` or a unique index is the only thing that holds under concurrency, so the service never
checks first; it writes, catches the specific SQLSTATE, and converts it to a domain error. Checking
first is a check-then-act race wearing a validation costume.

### PHASE 2 — complete (2026-09-06)

Authorization and resource ownership. Reasoning and the slice-by-slice record are in
`docs/PHASE_2.md`.

**Summary.** All three slices done: `users.role` with a `CHECK`, a seeded first
admin, organizations with one-per-user membership, `@Roles` + `RolesGuard`, and ownership scoping.
39 unit and 59 e2e tests green. The rule that carries forward to every `:id` route: **403 for the
wrong kind of account, 404 for an object that is not yours**, because a 403 there would confirm the
object exists. `PermissionsGuard` was deliberately not built.

**Slice 1 done (2026-09-05):** `users.role` via `ALTER TABLE` with a `CHECK` constraint, the `Role`
enum, `role` on every user response, and `npm run seed:admin` for the first admin. 33 unit and 34
e2e tests green. Two findings recorded in `docs/PHASE_2.md`: the configured `ADMIN_PASSWORD` was
shorter than `RegisterDto` allows, so the password policy now lives in one place
(`src/auth/password-policy.ts`) used by both the DTO and the script; and rolling this migration back
is **destructive**, because `down` drops the column, so `seed:admin` must be re-run afterwards.

**Slice 2 and 3 (2026-09-06):** organizations, `@Roles`/`RolesGuard`, and ownership scoping.
Applying slice 2 found three failures that stopped the app booting, all the same root cause worth
remembering: **`@UseGuards` constructs guards in the controller's own module injector**, so a guard's
dependencies must be reachable from there, not just from the module that defines the guard.

Decisions confirmed by the owner on 2026-08-30, now locked:
- **Role and organization are looked up per request, not carried in the JWT.** Phase 1 accepted a
  15-minute stale *session*; a 15-minute stale *authorization* is a privilege-escalation window,
  which is a materially worse trade. Cost is one primary-key lookup, and caching it is a Phase 5
  problem once it is measurable.
- **`RolesGuard` earns its place; `PermissionsGuard` does not, yet.** With three fixed roles a
  permission layer is a mapping table with one entry per role. Revisit if organizations ever need
  custom roles.
- **Ownership is not a guard.** A guard would load the resource, then the handler loads it again:
  two queries and a check-then-act gap. Instead the authorization becomes part of the query the
  service already runs (`WHERE id = :id AND organization_id = :callerOrgId`). One query, no gap,
  and no unscoped query exists for a future code path to forget to guard.
- **404, not 403, for objects the caller may not see.** A 403 confirms the object exists.
- **`users.role` as `text` + `CHECK`, `NOT NULL DEFAULT 'USER'`**, so the `ALTER TABLE` works
  against existing rows with no backfill.
- **Phase 2 builds the mechanism and applies it only to resources that exist today.** Authorization
  rules for events, ticket types and reservations belong to Phase 3, where those entities are born.

### PHASE 4 — complete (2026-10-04)

Transactions and concurrency. Reasoning, the EXPLAIN output and the strategy comparison are in
`docs/PHASE_4.md`. Committed as `2c9a0a3`.

**Both writers on the hot row are protected, with different tools, because they make different
decisions.** The buyer decrements through a single conditional `UPDATE` whose guard lives in the
`WHERE` (`quantity_available >= :quantity`), so Postgres decides under the row lock and
`affected === 0` *is* the sold-out answer rather than an error. The organizer editing capacity
cannot use that form — it needs the current value to compute the new one — so `updateForCaller`
became transactional and takes the row with `pessimistic_write`. One phase, two mechanisms, and
that is the point.

Three things worth carrying forward:
- **`EvalPlanQual` is what makes the conditional `UPDATE` correct without a retry loop.** Under
  READ COMMITTED a blocked `UPDATE` re-checks its `WHERE` against the new row version once the lock
  is released, so the guard cannot be evaluated against stale data. Without that guarantee the
  single statement would be as racy as check-then-act.
- **A regression test must be proven against the broken code.** The capacity-edit tests were
  verified by reverting the fix: `expected 515 to be 510` and `expected 42 to be 45`. A green test
  nobody has ever seen fail proves nothing.
- **Authorization and locking must be two separate queries.** The scoped lookup joins `events` and
  a locking read cannot join, so `updateForCaller` authorizes first, then re-reads the row
  `FOR UPDATE`. The arithmetic runs on the locked values, never on the scoped ones.

`src/database/with-retry.ts` retries only serialization failures (`40001`) and deadlocks (`40P01`),
never a `ConflictException` and never a unique violation: retrying a business rejection only
rejects again. Lock ordering is fixed at `ticket_types` then `users`, which is what
`test/deadlock.e2e-spec.ts` exists to hold in place.

### PHASE 5 — complete (2026-10-11)

Redis, caching, rate limiting and BullMQ. `docs/PHASE_5.md` holds the complete code of every file;
the version with the lesson and the reasoning is `git show 5a33ba4:backend/docs/PHASE_5.md`.
Committed as `51db949`, `1609b95` and `e5ba734`.

Delivered and verified: Redis 8 in Compose with `noeviction` and AOF; one global `ioredis` client
shared by the cache, the limiter and the health probe; cache-aside over the **mapped response DTO**
in the controller rather than over entities; invalidation by delete, always after the commit;
negative caching for events that do not exist; single-flight with `SET NX PX`; a fixed-window
limiter as a Lua script with two throttlers (`default`, and a stricter `auth` applied by
`@StrictRateLimit()` on login and register); and a BullMQ maintenance queue whose one job purges
expired refresh tokens hourly. 48 unit and 225 e2e tests green, typecheck and lint clean, and one
scheduler in `bull:maintenance:repeat` after eighteen application boots.

Five things worth carrying forward:
- **Fail-open without a timeout is not fail-open; it is a hang.** With `maxRetriesPerRequest: null`
  and the offline queue open, ioredis holds commands pending forever while Redis is down: `GET`
  never settles, so every `catch` below it is unreachable and the cache's own promise — slower,
  never broken — is false. Measured: 3000 ms still pending against 1 ms rejecting. The client needs
  `enableOfflineQueue: false`, a small `maxRetriesPerRequest` **and** `commandTimeout`, because the
  three cover three different failures (socket down, in flight when it died, server wedged).
- **BullMQ does not share the client.** Given plain `{ host, port }` it opens its own connections
  and sets `maxRetriesPerRequest: null` itself, because its workers block on reads. `null` on the
  shared client therefore buys nothing and breaks everything else on it.
- **`upsertJobScheduler` under a fixed id, never `repeat` with a derived `jobId`.** BullMQ 6 removed
  `repeat` from `JobsOptions`, and a `jobId` that varies (a day stamp, say) stacks a new schedule on
  every restart while the old ones keep firing.
- **A lock is released by compare-and-delete, never by a bare `DEL`.** A `load()` slower than the
  lock's TTL means the lock may already belong to someone else, and an unconditional `DEL` hands it
  to a third caller while the second is still working. The holder writes a random token and a Lua
  script deletes only on a match.
- **Cache the response, not the entity.** An entity round-tripped through JSON hands the mapper a
  string where it expects a `Date`, and `JSON.stringify` keeps fields that `@Exclude()` would have
  dropped, so a cached plain object bypasses `ClassSerializerInterceptor` and leaks them. Caching
  per route is also the only way it stays impossible to cache a response that depends on who asked.

Deliberately still open: cache and queue share one Redis under `noeviction`, so unbounded cache
growth would block `queue.add()` and the limiter's own writes, and the limiter then fails open —
the production answer is two instances (cache `allkeys-lru`, queue `noeviction`) and the decision is
deferred; `X-Forwarded-For` and `trust proxy` stay untouched until Nginx arrives in Phase 11, so the
limiter keys on the socket address; and `npm audit` reports four production advisories in the
Express 5 chain under `@nestjs/platform-express` (`proxy-addr` critical, `multer`, `qs`), none of
them from the Redis packages.

### PHASE 6 — complete (2026-10-21)

Background jobs. `docs/PHASE_6.md` holds the code of every file; the version with the reasoning,
findings and broken-code proofs is `git show a5b8cfd:backend/docs/PHASE_6.md`. Slice 6
(emails): **password reset was built on 2026-10-24** as an auth feature of its own, with Mailpit in
development (`docs/PASSWORD_RESET.md`). Verification and notification emails stay open until they
have a business reason, and a real provider comes at Phase 12.

Delivered and verified: a delayed BullMQ job per reservation (`jobId: expire-<uuid>`, priority 1)
queued after the commit; `expireIfDue`, idempotent by state through one guarded
`UPDATE ... WHERE status = 'PENDING' AND expires_at <= now()` that returns inventory only when
`affected === 1`; a per-minute sweep (`upsertJobScheduler`, priority 5) over `(status, expires_at)`
that releases reservations whose job was lost; 5 attempts with exponential backoff, failed jobs kept
24 h for diagnosis only; `concurrency: 5` read against `DB_POOL_MAX=10`; `worker.close()` in
`onModuleDestroy`. 48 unit and 254 e2e tests green, typecheck, lint and build clean, and every new
test was seen failing against code broken the one way it guards.

Five things worth carrying forward:
- **BullMQ 6 rejects `:` in a custom job id** (outside the legacy three-part repeat form), because
  `:` separates Redis key segments. `expire:<id>` made every `POST /reservations` return 500, and
  nothing short of a real Redis could see it.
- **Work after a commit must not fail the request.** A failed `queue.add` returned 500 for a
  reservation already holding tickets, inviting a retry that holds a second batch. With Redis down
  it does not fail at all: the producer connection is non-blocking, so ioredis keeps its offline
  queue and 20 retries, and the call was still pending after 10 s. Decided **fail-open**:
  `queue.add` races a 1 s timer, a failure is logged, and the sweep releases the reservation.
- **A transaction per row is not isolation per row.** One row's exception escaped the sweep's loop
  and stopped the batch, and ordering by `expires_at` put the same poisoned row first every minute.
  It needs a `try/catch` per row.
- **`queue.drain(true)` does not stop a job scheduler** (measured: 7 jobs in 3 s after a drain). A
  schedule written by `start:dev` lives in the shared Redis and fires during e2e runs, so the expiry
  suite removes it in `beforeAll`. ~~Do not run `start:dev` and `test:e2e` together: its worker
  takes the tests' jobs.~~ Closed by Phase 9: the e2e suite has its own Redis, and the two were run
  side by side.
- **`onModuleDestroy` earns its place although `@nestjs/bullmq` closes workers itself.** It does so
  in `onApplicationShutdown`, the phase in which TypeORM destroys the `DataSource`; with the hook
  removed, the in-flight job's write was lost.

Deliberately still open: the gap between the commit and `queue.add` stays, covered by the sweep,
until the Phase 7 outbox; and during a Redis outage each new reservation leaves a command in
ioredis's offline queue until its retries run out.

### PHASE 7 — complete (2026-10-24)

Events and the transactional outbox. `docs/PHASE_7.md` holds the code of every file; the plan with
the reasoning is `git show 5a33ba4:backend/docs/PHASE_7.md`.

Delivered and verified: `ReservationCreated`, `ReservationExpired` and `PaymentCompleted` written
to an `outbox` table in the same transaction as the state change they record; a relay, run every
second by a BullMQ job scheduler, that claims a batch in a short transaction (`FOR UPDATE SKIP
LOCKED` plus a 30 s lease in `locked_until`), publishes outside any transaction through
`@nestjs/event-emitter`, then marks each row published or records the attempt and error; order by
an identity `position`; a failed event holding back the later events of its aggregate; rows past 10
attempts kept for diagnosis; an hourly purge of rows published more than 7 days ago; and a partial
index on unpublished rows. Expiry scheduling moved from `ReservationService` into a
`ReservationCreated` listener, so `POST /reservations` no longer touches Redis and **the Phase 6 gap
between the commit and `queue.add` is closed**. 48 unit and 272 e2e tests green, typecheck, lint and build
clean, the migration rolled down and up twice, and every new test seen failing against code broken
the one way it guards.

Four things worth carrying forward:
- **`@OnEvent` defaults to `suppressErrors: true`.** A throwing listener is logged and swallowed,
  `emitAsync` resolves, and the relay would mark a failed event published: silent loss, the exact
  thing the outbox exists to prevent. Every listener the relay depends on sets
  `suppressErrors: false`.
- **The plan's relay held its transaction while publishing**, but publishing runs listeners and the
  expiry listener calls Redis, which the locked rule forbids inside a transaction. Decided by the
  owner on 2026-10-21: claim with a lease in a short transaction, publish outside it. SKIP LOCKED
  only separates claims that overlap in time; the lease is what keeps a second relay off rows whose
  claim already committed.
- **Never order events by a wall clock.** `created_at` is the transaction start on the database
  server's clock. Two tests failed about once in seven runs and never alone, and both failures fit
  only one thing: a `ReservationExpired` sorted ahead of its own `ReservationCreated`, written about
  50 ms earlier, which means the server clock stepped backwards. Docker's WSL2 VM is known to drift
  and resync; a probe on a freshly restarted VM saw no step, so the cause is inferred, not caught.
  Ordering is now by an identity column (owner's decision, 2026-10-24), `orders by insertion, not
  by the clock` simulates the step, and tests assert emission order with a spy, never by sorting on
  timestamps.
- **A test that can pass by luck must be made deterministic.** Two relays started together are
  separated by SKIP LOCKED alone; starting the second from inside the first's publishing makes the
  lease the only thing keeping them apart, and only then does removing the lease fail the test.

Deliberately still open: ~~publishing is in-process until Kafka in Phase 8~~ (closed by Phase 8);
`LISTEN/NOTIFY` only once the 1 s latency is measured as a problem; no alert on rows past the
attempt limit until Phase 12; no event
for a cancellation (the spec lists three); the plan's `processed_events` registry not built,
because no listener needs it; and a batch of 50 with a 1 s listener timeout can outlive the 30 s
lease and let another relay republish, which at-least-once allows.

### PHASE 8 — complete (2026-10-24)

Kafka and distributed systems concepts. `docs/PHASE_8.md` holds the code of every file; it was
written as the full proposal first and regenerated from the source once implemented.

Decided by the owner on 2026-10-24: the `@confluentinc/kafka-javascript` client (librdkafka, with
prebuilt Windows x64 and Linux arm64 binaries); two consumers, the expiry scheduler and a
`ticket_type_sales` read model; messages as a JSON envelope validated with class-validator.

Delivered and verified: Kafka 4.3 in KRaft mode in Compose on `127.0.0.1`, topic auto-creation off;
the relay publishes each outbox row to `reservation-events` (3 partitions, keyed by `aggregate_id`)
through an idempotent producer with `acks: -1`, as an envelope carrying `eventId`, `eventType` and
`version`; `outbox.version`, with `PaymentCompleted` v2 adding `ticketTypeId` and `quantity` and v1
upcast from the reservation; a `KafkaEventConsumer` base with manual commits after handling
(at-least-once), 3 attempts in place with backoff, and a dead-letter topic carrying the original
bytes plus `x-original-*`, `x-consumer-group` and `x-error` headers; the expiry listener replaced by
the `reservation-expiry` group, idempotent through `jobId`; the `ticket-sales` group, idempotent
through an `inbox` table keyed by `(consumer, event_id)`; and `@nestjs/event-emitter` removed.
48 unit and 285 e2e tests green, typecheck, lint and build clean, no `test-*` topics left behind,
the three migrations rolled down and up twice, and every new test seen failing against code broken
the one way it guards (13 breaks).

Five things worth carrying forward:
- **A broker outage is not a bad message.** The relay counts an attempt only when Kafka refuses
  the message itself (`ERR_MSG_SIZE_TOO_LARGE`, `ERR_RECORD_LIST_TOO_LARGE`, `ERR_INVALID_MSG`,
  `ERR_INVALID_RECORD`); anything else releases the leases and stops the batch, or with a relay
  run every second an outage would push rows past the 10-attempt limit within seconds. It is
  classified by `code`, because the client's `retriable` flag is only meaningful for a
  transactional producer.
- **Never throw from `eachMessage`.** The client redelivers the message, so a poison message
  blocks its partition forever. Parsing, validation and the handler all end in either a commit or
  a dead letter.
- **The inbox row must share the effect's transaction.** Written before it, a failed effect leaves
  the event marked handled and it is lost; written after it, a crash in between counts the sale
  twice. A unique violation on `inbox_pkey` is the duplicate answer.
- **librdkafka retries a send for five minutes by default** (`message.timeout.ms` 300000), which
  during an outage would hold the relay's batch ten times past its 30 s lease. It is 10 s here.
- **Every test app gets its own Kafka namespace** (`test-<uuid>.` on topics and groups). With
  `fromBeginning`, a shared topic would hand each suite the messages of every earlier run, other
  suites and the dev server. `test/kafka-global-setup.ts` deletes the `test-*` topics afterwards.

Deliberately still open: the inbox grows without a purge; if Kafka is down at boot the consumers
stay stopped until a restart, while the producer reconnects on the next publish; ~~nothing reads
`ticket_type_sales` yet~~ (closed by the sales view); `health` does not check Kafka; and no module
is extracted into a service, since the spec asks for that only with a concrete boundary and reason
(planned as Phase 13 on 2026-10-30).

### After Phase 8 — password reset, sales view, browser tests (2026-10-24)

Approved by the owner on 2026-10-24. `docs/PASSWORD_RESET.md`, `docs/SALES_VIEW.md` and
`docs/BROWSER_TESTS.md` hold the code of every file.

Delivered and verified: **password reset** (the request only queues the address and answers 202
for every address; the worker issues a 32-byte token stored as SHA-256, 30 minutes, newest link
only, one email per address per minute; confirming is one conditional `UPDATE ... RETURNING` that
also revokes every refresh token; links in the fragment, built from `FRONTEND_URL`; nodemailer
10.1.7 to Mailpit); a **sales view** (`GET /events/:eventId/sales` for organizers and admins,
scoped inside the query, read from `ticket_type_sales`, shown on the venue event page); and
**browser tests** (Playwright, 10 tests over sign-in, holding and paying, cancelling, password
reset and sales). 48 unit and 308 e2e tests green, 10 browser tests green twice, typecheck, lint
and build clean in both apps, and every new test seen failing against code broken the one way it
guards (12 breaks for reset, 4 for sales, 3 in the browser).

Five things worth carrying forward:
- ~~**The `.env` admin and the e2e suites share `admin@example.com`.**~~ Closed by Phase 9: the
  e2e suites run on their own database and never touch the `.env` admin. The browser tests still
  seed `browser-admin@example.com`.
- **A `null` wildcard in a scoped query is a trap.** `$2 IS NULL OR organization_id = $2`, with
  `null` meaning "admin", would also hand every event to a caller who has no organization. An
  explicit `isAdmin` flag makes that caller match nothing.
- **Links in emails come from configuration, never from the request.** The browser tests' frontend
  on port 5174 got links to 5173 until its backend was started with its own `FRONTEND_URL`.
- **Check `npm audit` on a pinned version, not only its age.** nodemailer 10.1.0, two weeks old,
  had three advisories in the address parser that reads the `to` field; 10.1.7 has none.
- **Kafka down at boot delays the API by about three minutes** (measured: serving after 176 s).
  Each consumer spends about 80 s failing to connect, one after another, before Nest listens.

Deliberately still open: the Kafka boot delay above; `npm audit` in `frontend/` reports two high
advisories that predate this work (`vite` 8.2.x and `source-map-js`); verification and
notification emails; and ~~demo data in the dev database is wiped by every `test:e2e` run~~
(closed by Phase 9).

### PHASE 9 — complete (2026-11-07)

Testing and Testcontainers, run as a hardening pass. `docs/PHASE_9.md` holds the reasoning, the
findings and what verified each slice; the plan in Albanian is `git show bf9178d:backend/docs/PHASE_9.md`.
Committed as `e1631f1`.

Decided by the owner on 2026-11-02 (V1 to V5 in the doc): one set of containers per run in Vitest's
`globalSetup`; Kafka from the same `apache/kafka` image through `GenericContainer`; only the
`testcontainers` package; a hermetic test environment with per-run secrets; and Docker Desktop
binding published ports to `127.0.0.1`.

Delivered and verified: the e2e suite on throwaway Postgres, Redis, Kafka and Mailpit, independent
of the development stack and of `.env`; a schema suite (every `down()` the exact inverse of its
`up()` at each of 14 steps, 31 cases covering all 29 constraints with a registry that fails on an
uncovered one, and a TypeORM drift guard); 53 new unit tests in 7 files with DI as the seam; four
races through HTTP, including the spec's 1 ticket against 100 buyers; a security suite (401 on every
non-public route read from Express, 8 mass-assignment cases, prototype pollution, SQL stored as
text); and coverage as a map (92.6% lines and 74.0% branches merged), which found two untested
rules. 101 unit and 367 e2e tests; typecheck, lint and build clean; 25 deliberate breaks, every one
caught. The last full run, on the final code: 26 files, 367 of 367, in 402 s.

Five things worth carrying forward:
- **Testcontainers publishes on every interface**, undoing the loopback binding `compose.yaml`
  chose on purpose; it has no option for it. Fixed with `"ip": "127.0.0.1"` in Docker's engine
  config and verified with `docker ps`.
- **TypeORM's schema diff against a Knex schema is pure noise in four shapes** (dropping `CHECK`s,
  indexes and Knex-named uniques, renaming foreign keys, `CURRENT_TIMESTAMP` versus `now()`) and no
  column change. Classified by shape, "anything else is drift" became a guard with no false alarms.
- **A race test can pass because another guard stops the race.** "Charged once" passed with the
  confirm lock removed, because the balance refused the second charge. The data now leaves the lock
  as the only defence.
- **Heavy work inside an `it` is flaky under load.** The default timeout is 5 s; the migration test
  and the drift guard now have room, and boot like every other suite.
- **Mailpit's receive stamps do not follow send order on this machine** (one pair in five came back
  reversed). The reset test now never depends on which email is "newest". Same family as Phase 7:
  never order by a clock you do not own.

Deliberately still open: the e2e run takes 8 to 13 minutes; the browser tests still use the
development stack; image tags are duplicated in `compose.yaml` and `test/global-setup.ts`;
moderate `npm audit` advisories through `testcontainers` (dev-only, accepted); `__proto__` and
`constructor` in a body are dropped by `class-transformer` rather than refused; `seed-admin` has no
test until Phase 12; the README beyond its test section still describes Phase 2; and `PHASE_9.md`
becomes code-only once the phase is committed.

### PHASE 10 — complete (2026-11-21)

Containerization. `docs/PHASE_10.md` holds the code of every file; the version with the reasoning,
findings and broken-code proofs is `git show d8e074a:backend/docs/PHASE_10.md`. Committed one
slice per commit as `00ffac6`, `1d3d48f`, `6d1b1ab`, `c5aed68` and `d8e074a`.

Delivered and verified: one backend image (`node:24.22.1-trixie-slim`, two stages, devDependencies
pruned, npm removed, root-owned files, user `node`, 345 MB) run by Compose under the `app` profile
with `read_only`, no capabilities and `no-new-privileges`; Kafka with a `HOST` and a `DOCKER`
listener; a one-off `migrate` service the others wait for, with Knex in the image and
`process.loadEnvFile` in place of `dotenv`; the API and worker split (`CoreModule`, `ApiModule`,
`WorkerModule`, five background modules), so the API serves in 3.8 s with Kafka down instead of
176 s; `seed-admin` as a one-off in the `seed` profile; `GET /health/live` beside readiness, and a
readiness healthcheck on `api`; and a frontend image whose `dist` is byte-identical to a host
build. 102 unit and 373 e2e tests; typecheck, lint and build clean; every new test seen failing
first.

Five things worth carrying forward:
- **An entity's relation target must be registered wherever the entity is.** Under
  `autoLoadEntities`, the worker loaded `User` and `TicketType` without `OrganizationModule` and
  `EventModule`, and TypeORM refused to start. The e2e suite cannot see this, because `AppModule`
  loads everything; `test/process-split.e2e-spec.ts` checks each root.
- **A plain `docker compose down` skips profiled services but removes their network**, and the
  stopped container then fails with `network not found`. Naming a service enables only its own
  profile, so a dependency must share it: `migrate` is in both `app` and `seed`.
- **Host ports on `127.0.0.1` are shared with every Compose project on the machine.** Another
  project's Postgres held 5432 and `npm run db:status` reached it; only a different password kept a
  migration off the wrong database.
- **Compose never restarts an unhealthy container.** Its healthcheck feeds `depends_on`, the wait
  option of `up` and `docker ps`, so it calls readiness, and liveness waits for a supervisor.
  Measured: `api` unhealthy after 39 s with Postgres down, still running, healthy again 11 s after
  it came back.
- **Removing npm from the runtime image does not shrink it**: the base layer keeps the files. And
  `npm install <pkg>` does not move an existing devDependency; that takes `-P`.

Deliberately still open: the worker has no healthcheck and no service has a restart policy
(Phase 12); one environment and one validation serve both processes, so the worker holds
`JWT_SECRET` and the API holds Kafka and SMTP settings; ~~the worker connects to Kafka as
`event-ticketing-api`~~ and ~~`vite` 8.2.0 to 8.2.3 dev-server advisories~~ (both closed by
Phase 11);
npm 11 `allowScripts` warnings over the librdkafka download; base images pinned by tag, not digest;
manual rollback and one database user for migrator and API; two connection pools, three with
Phase 11's replica; and the browser path to the API container driven with curl only.

### PHASE 11 — complete (2026-11-23)

Nginx, reverse proxy and HTTPS. `docs/PHASE_11.md` holds the code of every file; the version with
the reasoning, findings and broken-code proofs is `git show 6ad47ed:backend/docs/PHASE_11.md`.
Committed one slice per commit as `70d3c6b`, `5ff56ac`, `636583d`, `c1e5fbf` and `6ad47ed`.

Delivered and verified: the reachable production advisories fixed first (`proxy-addr` 2.0.8, whose
critical advisory is IP spoofing through trust subnets, `body-parser` 2.4.0, `qs` 6.17.1), plus
`vite` 8.2.4; an Nginx edge (`nginx-unprivileged` 1.30.6, a `web` stage of the frontend image,
read-only, no capabilities) that serves `dist` with an SPA fallback and year-long caching for
hashed assets and proxies `/api` through an upstream with `zone` and `resolve`; the API without a
host port; `TRUST_PROXY` naming only the edge, so the rate limiter keys on the client; HTTPS on
8443 with TLS 1.2 and 1.3, HTTP/2 and a fixed redirect from 8081; six security headers on every
response with a self-only CSP and no HSTS on localhost; and two API replicas in round robin. 112
unit and 376 e2e tests; every new test seen failing first; a headless browser loaded the app over
HTTPS with no CSP violation.

Five things worth carrying forward:
- **Trust exactly the proxy you run.** Express walks `X-Forwarded-For` from the right and stops at
  the first untrusted address; with only Nginx trusted, a client-written entry never wins, and a
  container reaching the API directly is keyed on its own address. Measured through
  `X-RateLimit-Remaining`: host spoofs changed nothing, a container got its own bucket, and its
  direct calls with spoofed headers stayed in it.
- **A location with its own `add_header` drops the server's.** The security headers live in one
  snippet included in every `location`, and `always` puts them on error responses.
- **HSTS covers the host name on every port.** On localhost it would force Vite's
  `http://localhost:5173` onto HTTPS for a year, so it waits for a real domain.
- **A stopped container's address goes silent rather than refusing.** A request that lands on a
  replica that has just died waits out the connect timeout (2 s); in one of two outages one such
  request got a 504 instead of a retry, inferred to be a race with re-resolution.
- **Check every port before you claim it.** An Apache held host 8080 and Docker reported only
  "access forbidden"; the edge moved to 8081. Docker Desktop's DNS (`127.0.0.11`) also exists only
  on user-defined networks.

Deliberately still open: `multer` 2.2.0, pinned by `@nestjs/platform-express` 12.0.1 and never
mounted, until a Nest upgrade; 80/443, a real domain, Let's Encrypt and HSTS in Phase 12; host
clients sharing one bucket on Docker Desktop, and the userland proxy to check on a Linux VPS; a
shorter connect timeout or draining a replica before stopping it, with Phase 12's deploys;
`application_name` naming the worker `event-ticketing-api`; and `API_TARGET=http://localhost:3001`
no longer available, since the API has no host port.
