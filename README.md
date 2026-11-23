# Event Ticketing Platform

A high-concurrency event ticketing system, built incrementally as a learning and
portfolio project. The interesting problem is preventing ticket overselling
under concurrent load; everything else exists to support that.

Built as a **modular monolith**. Phases are defined in
[`docs/PROJECT_SPEC.md`](docs/PROJECT_SPEC.md); the working agreement, locked
decisions and current phase live in [`CLAUDE.md`](CLAUDE.md). Per-phase design
reasoning lives in `docs/PHASE_<n>.md`.

**Status: Phase 2 complete.** Authentication works end to end, and so does
authorization: roles (`USER`, `ORGANIZER`, `ADMIN`) looked up per request rather
than carried in the token, organizations with one-per-user membership, and
ownership scoping that gives `403` for the wrong kind of account and `404` for
an object that is not yours. No events or tickets yet (Phase 3).

## Stack

| Layer | Choice |
| --- | --- |
| Runtime | Node 24 LTS, TypeScript 6, ESM |
| Backend | NestJS 12 |
| Database | PostgreSQL 17 |
| ORM | TypeORM 1.x (entities and queries) |
| Migrations | Knex (CLI only, CommonJS) |
| Auth | `@nestjs/jwt` (HS256), argon2id via `@node-rs/argon2` |
| Frontend | Vite 8, React 19, TypeScript |
| Tests | Vitest, Supertest, `@nestjs/testing` |
| Lint | oxlint |

Redis, BullMQ and Kafka arrive in later phases, and only once there is a
concrete problem for them to solve.

## Prerequisites

- Node 24 or newer (`.nvmrc` pins the major version)
- Docker Desktop, running
- npm

Only PostgreSQL runs in Docker. The backend and frontend run directly on the
host until Phase 10.

## First-time setup

```bash
cp .env.example .env
```

Then edit `.env`: set `POSTGRES_PASSWORD`, and generate a `JWT_SECRET` with

```bash
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

The app refuses to start if `JWT_SECRET` is shorter than 32 characters.

```bash
docker compose up -d      # starts PostgreSQL, waits until healthy

cd backend && npm install
npm run db:up             # applies all migrations
cd ../frontend && npm install
```

## Running

```bash
docker compose up -d                 # PostgreSQL, Redis, Kafka, Mailpit

cd backend && npm run start:dev      # API and worker in one process, http://localhost:3000/api/v1

cd frontend && npm run dev           # UI  on http://localhost:5173
```

Open <http://localhost:5173>. The page calls `/api/v1/health` and reports
whether the API and database are reachable. There is no login form yet; the
frontend exists to exercise API flows, and Phase 2 is where an authorized flow
becomes worth wiring up.

The frontend only ever uses **relative** API paths. The Vite dev server proxies
`/api` to the backend, so the browser sees a single origin in development,
exactly as Nginx will provide in production. That is why the API configures no
CORS: there is no cross-origin request to permit, and CORS only ever relaxes the
browser's same-origin policy.

## Running in containers

Development runs on the host as above. The production images run beside the
same infrastructure under Compose profiles, so a plain `docker compose up -d`
never starts them.

```bash
bash frontend/nginx/generate-dev-cert.sh   # once, from Git Bash: a self-signed certificate for localhost

docker compose up -d --wait web worker     # migrate runs first; open https://localhost:8443
docker compose run --rm seed-admin         # create or promote the ADMIN from .env

docker compose down web api worker migrate seed-admin   # before a plain `docker compose down`
```

- **Nginx (`web`) is the only way in.** It serves the frontend, proxies `/api`
  to two API replicas in round robin, and ends TLS on `https://localhost:8443`.
  `http://localhost:8081` only redirects there (host port 8080 is taken by
  another web server on the development machine). The browser warns about the
  self-signed certificate once.
- One backend image runs as two processes: `api` serves HTTP only and never
  connects to Kafka; `worker` runs every BullMQ worker, job schedule, Kafka
  consumer and the outbox relay. `migrate` applies pending migrations and exits,
  and both wait for it. The API has no host port, so the Vite dev server cannot
  point at it; develop against `npm run start:dev` as above.
- The API trusts `X-Forwarded-For` only from Nginx (`TRUST_PROXY`), so the rate
  limiter keys on the client. Every response carries the security headers,
  including a self-only Content Security Policy; HSTS waits for a real domain.
- The containers get their variables from `compose.yaml`, which reads the root
  `.env`; nothing is baked into the images, and the TLS key is mounted
  read-only from the gitignored `frontend/nginx/certs/`.
- `docker compose down` alone skips the profiled services but removes their
  network, and a stopped container then fails to start with "network not found".

## API

All routes are under `/api/v1`.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/health` | none | Readiness: `503` when the database is down, `degraded` when Redis is |
| `GET` | `/health/live` | none | Liveness: touches no dependency |
| `POST` | `/auth/register` | none | Create an account. `201`, or `409` if the email is taken |
| `POST` | `/auth/login` | none | `200` with `{ accessToken, expiresIn }`, plus the refresh cookie |
| `POST` | `/auth/refresh` | refresh cookie | Rotate the refresh token, return a new access token |
| `POST` | `/auth/logout` | refresh cookie | `204`. Revokes the token family, clears the cookie |
| `GET` | `/auth/me` | `Authorization: Bearer` | The caller's own `{ id, email, role, organizationId }` |
| `POST` | `/organizations` | `ADMIN` | Create one. `201`, or `409` if the name is taken |
| `POST` | `/organizations/:id/organizers` | `ADMIN` | `204`. Attaches a user and promotes them to `ORGANIZER` |
| `GET` | `/organizations/:id` | `ADMIN`, or a member | `200`, or `404` if it is not yours |
| `PATCH` | `/organizations/:id` | `ADMIN`, or that organization's `ORGANIZER` | `200`, or `404` if it is not yours |

On the `:id` routes, `403` means the wrong kind of account and `404` means the
object is not yours. They are different on purpose: a `403` there would confirm
the organization exists.

The access token is returned in the body and belongs in memory on the client.
The refresh token is an opaque value in an `HttpOnly`, `Secure`,
`SameSite=Strict` cookie scoped to `/api/v1/auth`.

## Commands

Run from `backend/`:

| Command | Purpose |
| --- | --- |
| `npm run start:dev` | API with watch mode |
| `npm run build` | Compile to `dist/` |
| `npm test` | Unit tests (112) |
| `npm run test:e2e` | End-to-end tests (376). **Needs Docker running**; starts its own Postgres, Redis, Kafka and Mailpit |
| `npm run test:cov` / `npm run test:e2e:cov` | The same with a coverage report in `coverage/` |
| `npm run lint` | oxlint |
| `npm run typecheck` | Type-check the app |
| `npm run typecheck:db` | Type-check `knexfile.cjs` and the migrations |
| `npm run db:make <name>` | Create a migration |
| `npm run db:up` | Apply pending migrations |
| `npm run db:down` | Roll back the last batch |
| `npm run db:status` | Show applied and pending migrations |
| `npm run seed:admin` | Create or promote the first ADMIN. **Needs `npm run build` first** |

Run from `frontend/`: `npm run dev`, `npm run build`, `npm run lint`.

**Use the `db:*` scripts, never bare `npx knex`.** Knex will not auto-discover a
`knexfile.cjs` (its built-in list of config extensions does not include `cjs`),
so a direct `npx knex migrate:make name` fails with "Failed to resolve config
file". The scripts pass `--knexfile knexfile.cjs`, which is what makes it work.

**The e2e suite runs on throwaway containers** (Testcontainers), started once
per run. It never touches the development database and does not read `.env`, so
it can run while `npm run start:dev` is up. If Docker is not running, it fails in
global setup before any test runs.

Testcontainers publishes container ports on every network interface. To keep
them on loopback, as `compose.yaml` does, add `"ip": "127.0.0.1"` under Docker
Desktop, Settings, Docker Engine.

## Layout

```
.
├── compose.yaml            dev infrastructure (PostgreSQL only for now)
├── .env                    single source of truth, read by Compose AND backend
├── docs/PROJECT_SPEC.md    the full phase plan
├── docs/PHASE_1.md         Phase 1 design reasoning and record
├── docs/PHASE_2.md         Phase 2, in progress
├── CLAUDE.md               working agreement and locked decisions
├── backend/
│   ├── knexfile.cjs        migration tooling config
│   ├── db/migrations/      Knex migrations (.cjs)
│   ├── test/               end-to-end tests
│   └── src/
│       ├── config/         env validation, namespaced config slices
│       ├── database/       TypeORM wiring, naming strategy, pg error helpers
│       ├── common/         error envelope, validation helpers
│       ├── health/         GET /api/v1/health
│       ├── users/          User entity, Role, UsersService
│       ├── auth/           registration, login, tokens, guard, cookie
│       ├── scripts/        seed-admin
│       ├── app.setup.ts    prefix, body limits, cookie parser, shutdown hooks
│       └── main.ts
└── frontend/
    └── src/
        ├── api/client.ts   thin fetch wrapper, relative paths
        └── App.tsx
```

Feature modules sit directly under `src/`, alongside `health`. Remaining ones
(`organizations`, `events`, `ticket-types`, `reservations`, `payments`) are
created in the phase that needs them, not up front.

## Notes worth knowing

**Knex owns the schema, TypeORM describes it.** TypeORM runs with
`synchronize: false`, permanently. Migrations are the only thing allowed to
change the database. Write the migration first, then the entity.

**Migrations are `.cjs`, deliberately.** The backend is ESM (`"type": "module"`),
but the Knex CLI loads its config and migrations with `require()`. A `.cjs`
extension is always CommonJS regardless of the package type, so no loader and no
transpiler are needed. The one cost is that Knex will not auto-discover the
config file, which is why every `db:*` script passes `--knexfile knexfile.cjs`.
`npm run typecheck:db` type-checks the migrations through their JSDoc
annotations.

**The API is ESM.** Relative imports carry a `.js` extension even though the
file on disk is `.ts` (`import { AuthService } from './auth.service.js'`). That
is the Node ESM convention NestJS 12 scaffolds with; the extension refers to the
compiled output.

**Passwords are argon2id**, at the OWASP baseline (19 MiB, 2 iterations, 1
thread). Refresh tokens are hashed with SHA-256 instead, because slow hashing
exists to compensate for low entropy and 32 random bytes have none of that
problem.

**Login answers identically for a wrong password and an unknown account**, in
both message and duration. Same text with different timing would still let an
attacker enumerate registered addresses.

**A replayed refresh token revokes its whole family.** Rotation alone does not
prevent theft; presenting an already-consumed token proves two parties hold it,
so every token descended from that login is revoked at once.

**Every error leaves the API in one shape:**

```json
{
  "statusCode": 413,
  "error": "Payload Too Large",
  "message": "request entity too large",
  "path": "/api/v1/health",
  "timestamp": "2026-08-29T16:53:53.371Z"
}
```

Validation failures add a `details` array of `{ field, constraints }`. Unknown
errors return a generic 500 with no internals; the full stack goes to the log.

**Invalid configuration stops the process at boot**, listing every bad variable,
rather than failing later on the first request that needs it.

## Environment variables

`.env` at the repository root is read by both Docker Compose and the backend, so
the database credentials cannot drift apart. `.env.example` is committed; `.env`
is not.

| Variable | Purpose |
| --- | --- |
| `POSTGRES_HOST` | Backend only; Compose ignores it |
| `POSTGRES_PORT` | Published on `127.0.0.1` only |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | Credentials |
| `NODE_ENV` | `development` / `test` / `production` |
| `PORT` | API port |
| `DB_POOL_MAX` | TypeORM connection pool size |
| `DB_LOGGING` | `true` logs every SQL query |
| `TRUST_PROXY` | Optional. The reverse proxy allowed to set `X-Forwarded-For`; unset in development. Compose sets Nginx's address |
| `JWT_SECRET` | Access token signing key. Minimum 32 characters |
| `JWT_ACCESS_TTL_SECONDS` | Access token lifetime. 60 to 3600, default 900 |
| `REFRESH_TOKEN_TTL_DAYS` | Refresh token lifetime. 1 to 90, default 7 |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Seed script only. Not read by the API, and not validated at boot |
