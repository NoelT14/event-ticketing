# Event Ticketing Platform

A high-concurrency event ticketing system, built incrementally as a learning and
portfolio project. The interesting problem is preventing ticket overselling
under concurrent load; everything else exists to support that.

Built as a **modular monolith**. Phases are defined in
[`docs/PROJECT_SPEC.md`](docs/PROJECT_SPEC.md); the working agreement, locked
decisions and current phase live in [`CLAUDE.md`](CLAUDE.md).

**Status: Phase 0 complete** (project setup). No authentication or business
features yet.

## Stack

| Layer | Choice |
| --- | --- |
| Runtime | Node 24 LTS, TypeScript 6, ESM |
| Backend | NestJS 12 |
| Database | PostgreSQL 17 |
| ORM | TypeORM 1.x (entities and queries) |
| Migrations | Knex (CLI only, CommonJS) |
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
cp .env.example .env      # then edit POSTGRES_PASSWORD
docker compose up -d      # starts PostgreSQL, waits until healthy

cd backend && npm install
npm run db:up             # creates the knex bookkeeping tables
cd ../frontend && npm install
```

## Running

Three terminals, or two plus a detached container:

```bash
docker compose up -d                 # PostgreSQL

cd backend && npm run start:dev      # API on http://localhost:3000/api/v1

cd frontend && npm run dev           # UI  on http://localhost:5173
```

Open <http://localhost:5173>. The page calls `/api/v1/health` and reports
whether the API and database are reachable.

The frontend only ever uses **relative** API paths. The Vite dev server proxies
`/api` to the backend, so the browser sees a single origin in development,
exactly as Nginx will provide in production. That is why the API configures no
CORS: there is no cross-origin request to permit, and CORS only ever relaxes the
browser's same-origin policy.

## Commands

Run from `backend/`:

| Command | Purpose |
| --- | --- |
| `npm run start:dev` | API with watch mode |
| `npm run build` | Compile to `dist/` |
| `npm test` | Unit tests |
| `npm run test:e2e` | End-to-end tests (needs Postgres running) |
| `npm run lint` | oxlint |
| `npm run typecheck` | Type-check the app |
| `npm run typecheck:db` | Type-check `knexfile.cjs` and the migrations |
| `npm run db:make <name>` | Create a migration |
| `npm run db:up` | Apply pending migrations |
| `npm run db:down` | Roll back the last batch |
| `npm run db:status` | Show applied and pending migrations |

Run from `frontend/`: `npm run dev`, `npm run build`, `npm run lint`.

**Use the `db:*` scripts, never bare `npx knex`.** Knex will not auto-discover a
`knexfile.cjs` (its built-in list of config extensions does not include `cjs`),
so a direct `npx knex migrate:make name` fails with "Failed to resolve config
file". The scripts pass `--knexfile knexfile.cjs`, which is what makes it work.

## Layout

```
.
├── compose.yaml            dev infrastructure (PostgreSQL only for now)
├── .env                    single source of truth, read by Compose AND backend
├── docs/PROJECT_SPEC.md    the full phase plan
├── CLAUDE.md               working agreement and locked decisions
├── backend/
│   ├── knexfile.cjs        migration tooling config
│   ├── db/migrations/      Knex migrations (.cjs)
│   ├── test/               end-to-end tests
│   └── src/
│       ├── config/         env validation and namespaced config
│       ├── database/       TypeORM wiring, naming strategy
│       ├── common/         error envelope, validation helpers
│       ├── health/         GET /api/v1/health
│       ├── app.setup.ts    prefix, body limits, shutdown hooks
│       └── main.ts
└── frontend/
    └── src/
        ├── api/client.ts   thin fetch wrapper, relative paths
        └── App.tsx
```

Feature modules (`auth`, `users`, `organizations`, `events`, `ticket-types`,
`reservations`, `payments`) are created in the phase that needs them, not up
front.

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
file on disk is `.ts` (`import { AppService } from './app.service.js'`). That is
the Node ESM convention that NestJS 12 scaffolds with; the extension refers to
the compiled output.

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
