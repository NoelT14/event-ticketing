# Phase 9 — Testing and Testcontainers

The record of Phase 9: why it was cut the way it was, what each slice delivered, what broke along
the way, and what verified it. The code is in the source files, not here. The original plan, in
Albanian, is `git show 4735f7c:backend/docs/PHASE_9.md`.

Implemented 2026-11-02 to 2026-11-07. **Not committed** at the time of writing.

## 1. What the phase was for

The spec asks for "a serious testing strategy": unit tests for services, domain logic and
authorization; integration tests against real Postgres and Redis through Testcontainers; Supertest
end-to-end flows with negative security tests; and a warning that coverage does not prove
correctness. The 2026-08-29 amendment turned the phase into a hardening pass, because tests had
been written in every phase since Phase 0.

So the question was not "how do we start testing" but "where are the holes, and what does the way
we test cost us". The inventory answered both:

| Spec item | Before Phase 9 |
| --- | --- |
| Testcontainers | **Missing.** Every e2e suite ran on the development Compose stack |
| Unit tests for services and logic | 48 tests in 7 files; no application service had one |
| Real transactions, locking | Yes: `concurrency-*`, `deadlock` |
| Database constraints | A few, incidentally |
| Migrations | **No test.** up/down/up done by hand at each phase close |
| 1 ticket, 100 concurrent requests | **Missing.** Races were 20 service-level transactions, no HTTP |
| The eight e2e flows | All present |
| Negative security tests | Many, with gaps |
| Drift guard (entities against schema) | **Promised since Phase 0, never built** |

The biggest cost was the first row. Because the e2e suites lived on the development stack, every
run wiped the demo data, broke the `.env` admin password, could not run beside `start:dev` (its
worker stole the tests' jobs) or beside the browser tests, depended on personal `.env` values, and
reported an unreachable database as *skipped* rather than failed. One cause, six symptoms.

## 2. Decisions

Proposed in the plan and approved by the owner on 2026-11-02.

- **V1. One set of containers per run, started in Vitest's `globalSetup`**, not per suite. Suites
  still share one database inside a run, so their `TRUNCATE` in `beforeAll` and the per-app Kafka
  namespace stay. What they share is now disposable.
- **V2. Kafka from the same `apache/kafka:4.3.2` image as development**, through
  `GenericContainer`. `@testcontainers/kafka` 12.2.1 reads the image tag as a Confluent Platform
  version (`>=7.0.0` for KRaft), so it only understands `confluentinc/cp-kafka`; using that image in
  tests only would have tested a different broker from the one we run.
- **V3. Only the `testcontainers` package**, with `GenericContainer` for all four services and the
  health checks `compose.yaml` already had. One dependency instead of three.
- **V4. A hermetic test environment.** `@nestjs/config` merges `{ ...envFile, ...process.env }`
  unless `override` is set, so a variable placed in `process.env` beats `.env`. The global setup
  provides every variable the app validates; `JWT_SECRET` and the Postgres password are random per
  run, so no secret, not even a test one, is in git.
- **V5. Docker Desktop binds published ports to `127.0.0.1` by default** (`"ip": "127.0.0.1"` in
  `%USERPROFILE%\.docker\daemon.json`). Testcontainers publishes with `HostPort: "0"` and no
  `HostIp`, which means every interface, and has no public option to change it. This is machine
  configuration, not repository code; a new machine needs the same line.

## 3. Slice 1 — throwaway infrastructure for the e2e suite

**Delivered.** `test/global-setup.ts` starts Postgres 17, Redis 8, Kafka 4.3.2 and Mailpit in
parallel, applies the migrations with `knex.migrate.latest()`, and hands the app its environment
through Vitest's `provide`. `test/setup-env.ts` copies that environment into `process.env` before
any suite imports `AppModule`. `test/support/database.ts` holds the one Knex configuration that both
the global setup and the schema suite use; it does not go through `knexfile.cjs`, which reads
`../.env`. `test/kafka-global-setup.ts` is deleted, because the topics now die with the broker.

**Findings.**

- **Testcontainers publishes on every interface.** Verified in `generic-container.js` and fixed by
  V5. During the run, `docker ps` showed all five containers, Ryuk included, on `127.0.0.1` only.
- **`pg_isready` without `-h` lies during initialisation.** On first start the Postgres image runs a
  temporary server on the Unix socket only, runs the init scripts, stops it and starts the real one.
  A socket check says "ready" during the temporary server, and migrations started that early would
  land in the restart. The check goes over TCP, where only the real server listens.
- **The Compose health check cannot be reused for Kafka.** `kafka-broker-api-versions.sh` follows
  the advertised address `127.0.0.1:<host port>`, which does not exist inside the container. The
  setup waits for the log line `Kafka Server started`, confirmed in the broker's log, on a host port
  chosen before the broker starts, because the broker has to advertise it.
- **`npm audit`.** `testcontainers` 12.2.1 brings moderate advisories through `archiver` (old
  `glob` and `minimatch`, denial of service on crafted glob patterns). The only fix npm offers is a
  major downgrade to 10.10.4. Accepted: dev-only, `archiver` runs only when files are copied into a
  container, which we never do, and no attacker supplies the patterns.

**Verified.** With Compose stopped, the first run passed **308 of 308** in 720 s and left no
container behind; Ryuk removed itself seconds after the process exited. The final check ran the
whole suite with Compose up, `npm run start:dev` serving from it, and `.env` moved out of the
repository. The dev database held the same rows before and after (7 users, 5 events, 9
reservations, 6 payments), and the dev server kept answering its health check. With Docker
unreachable, a run fails in global setup after 12 s with "Could not find a working container
runtime strategy" and exit code 1; no test is reported as skipped.

## 4. Slice 2 — migrations, constraints, drift guard

**Delivered.** `test/schema.e2e-spec.ts`, working in a database of its own inside the run's
container, so rolling everything back cannot disturb another suite.

- **Each `down()` is the exact inverse of its `up()`, at every step of history.** For each of the
  14 migrations: snapshot the schema (columns with type, nullability and default; every constraint
  through `pg_get_constraintdef`; every index definition), run `up`, run `down`, compare, run `up`
  again. Then a full rollback must leave only Knex's bookkeeping tables, and `latest` must work
  again.
- **Every constraint has a case.** One statement per constraint that only that constraint can
  refuse, run in a transaction that is always rolled back, asserting the SQLSTATE and the constraint
  name: 14 `CHECK`, 6 `UNIQUE`, 9 `FOREIGN KEY`, 31 cases. A registry test compares the constraint
  names in `pg_constraint` with the names the cases cover, so a migration that adds a constraint
  without a case fails the suite. Delete behaviour is pinned too: an organization with events and a
  user with reservations cannot be deleted; deleting a user takes their refresh and reset tokens.
- **The drift guard.** TypeORM's `createSchemaBuilder().log()` against the migrated database. It
  wanted 67 statements, every one of them in four kinds of noise that exist only because Knex owns
  things entities never declare: 25 `DROP CONSTRAINT` (the `CHECK`s and Knex-named uniques), 12
  `DROP INDEX`, 9 foreign keys re-added under TypeORM's hashed names, and 21 `SET DEFAULT now()`
  where Knex wrote `CURRENT_TIMESTAMP`. It wanted **no column-level change at all**: no missing
  table, no missing or extra column, no type or nullability difference. The guard allow-lists those
  four kinds and treats any other statement as drift.

**Findings.** The first `up()` creates `knex_migrations` and `knex_migrations_lock`, and no `down()`
removes them, so the per-step comparison failed on the first migration until the snapshot left
Knex's own tables out. The `log()` probe ran once, was read, and was deleted; matching the noise by
shape is what made a strict guard possible instead of a useless one.

The first batch of break proofs also failed the per-step test and the drift guard on a break that
should only have tripped one constraint case. Run alone, only that case failed. Both tests had been
running inside an `it` under Vitest's 5-second default, one doing 42 migration steps and the other
booting the whole application, and that batch started while Docker was still tearing down the
previous run's containers. The migration test now has an explicit timeout and the drift guard boots
its app in `beforeAll`, like every other suite. A test that fails only when the machine is busy is a
flaky test; it was caught here because the break proofs happened to load the machine.

**Verified.** Five deliberate breaks, each caught by the test meant for it: a `down()` that forgets
to drop its column (the per-step test); `CHECK (quantity > 0)` weakened to `>= 0` (its constraint
case, and nothing else); a new constraint with no case (the registry); an entity column the schema
does not have, and an entity column made nullable (the drift guard).

## 5. Slice 3 — unit tests with dependency injection as the seam

**Delivered.** Six spec files, 50 tests, 98 unit tests in total.

| Spec | What it pins |
| --- | --- |
| `auth/auth.service.spec.ts` | An unknown account still runs the password check (the enumeration defence); it fails exactly like a wrong password; only the email unique violation becomes 409, any other stays a 500; `invalid` and `reuse` refresh outcomes issue nothing |
| `auth/jwt-auth.guard.spec.ts` | Missing, wrong-scheme and empty bearer are "missing"; garbage, foreign-secret and expired tokens are "invalid"; nothing is attached to the request unless the token verifies |
| `common/filters/all-exceptions.filter.spec.ts` | The envelope, `originalUrl`, validation details, exposed 4xx from `http-errors`, and a generic 500 for unknown errors, thrown strings and a 5xx that claims to be exposable |
| `kafka/event-envelope.spec.ts` | What is poison (no value, not JSON, not an object, each invalid field) and that unknown fields are dropped |
| `kafka/kafka-event-consumer.spec.ts` | Handle then commit; retry in place; dead-letter after the last attempt with the original bytes and headers; no retry for poison; **no commit when the dead letter cannot be written**, so the message comes back |
| `config/env.validation.spec.ts` | Every broken variable reported at once; a short JWT secret, a day-long access token and an unknown `NODE_ENV` refused |

The vocabulary the spec asks for, as it appears here. A **stub** answers with a canned value
(`findByEmailWithPasswordHash` returning `null`). A **mock** is asked afterwards how it was called
(`verifyAgainst` called once with `undefined`, which is the whole enumeration defence). A **fake** is
a small working implementation (`FakeKafka` records every publish and commit in order). And one
suite uses **none**: `JwtService` is pure computation, so the guard is tested with the real one;
faking it would test nothing. In every case `Test.createTestingModule` with `useValue` is the seam:
the class asks for `KafkaService` and gets the fake, without knowing.

Deliberately not unit-tested: `OutboxRelay` and the transactional services. Their logic is
interleaved with SQL, so a unit test would mock `EntityManager` and prove only that the code calls
what it calls. The e2e suites test them against the real database, which is what the spec means by
"do not mock infrastructure unnecessarily".

**Findings.** `Test.createTestingModule` installs a logger of its own, so `Logger.overrideLogger`
must run after `compile()`, not before. And a spec that loads `class-transformer` without Nest must
import `reflect-metadata` itself, or `@Type` throws at import.

**Verified.** Ten deliberate breaks, each caught by the test written for it: skipping the password
check for unknown accounts; turning every unique violation into 409; letting an unverifiable token
through; trusting `expose` on a 5xx; returning an unknown error's raw message; retrying poison;
committing after a failed dead letter; committing before handling; keeping unknown envelope fields;
accepting an 8-character JWT secret.

## 6. Slice 4 — races at the HTTP boundary

**Delivered.** `test/http-races.e2e-spec.ts`, four tests through real HTTP requests against a
listening server, with a pool of 10 connections in front of them.

- **The spec's own example.** One ticket, 100 buyers, 100 simultaneous `POST /reservations`:
  exactly one 201 and 99 409, `quantity_available = 0`, one reservation, one `reservation.created`
  in the outbox.
- **Charged once.** One reservation confirmed 20 times at once: one 201, 19 409, credits deducted
  once, one payment, one `payment.completed`.
- **Credits spent once.** Two reservations, credits for one, both confirmed at once: one 201, one
  409, balance 40 not -20, and the loser rolled back whole and is still pending.
- **Cancel against confirm.** Ten rounds on fresh reservations; whichever side wins, the outcome is
  consistent: confirmed means paid with inventory kept, cancelled means unpaid with inventory back.

All four passed against the existing code on the first correct run. The only failure was a test
bug: the outbox stores event types as `reservation.created`, not `ReservationCreated`, so the tests
now use the `DomainEvent` constants. That is the result that matters: Phase 4's conditional updates
and row locks hold at the HTTP boundary under 100 concurrent requests.

**Verified.** Four deliberate breaks, each caught: the `quantity_available >= :quantity` guard
removed from the decrement (the 100 buyers); the `credits >= :amount` guard removed from the
deduction (two payments, credits for one); confirm without its row lock; cancel without its row
lock (the cancel-against-confirm invariant).

**Finding: a race test can pass because a different guard stops the race.** The first version of
"charged once" gave the buyer 100 credits for a 60-credit reservation. With the confirm lock
removed, it still passed: after the first charge, the *balance* refused the other nineteen. Only
the cancel test noticed the missing lock. The buyer now has credits for every attempt, so nothing
but the lock can stop a second charge, and removing the lock fails the test. Without the lock the
code would still not charge twice, by its logic (inferred, not measured): the second transaction
deducts, then `payments_reservation_id_unique` refuses its payment and the whole transaction rolls
back. The unique index is the last line of defence; the lock is what turns that 500 into a clean
409.

## 7. Slice 5 — negative security tests

**Audit first.** Already covered before this phase: a tampered token and `alg: none` (e2e), a
foreign secret, expiry and a missing subject (unit), `role: 'ADMIN'` at registration, 404 rather
than 403 across every cross-tenant route, a forged `X-Forwarded-For`, the hardened refresh cookie,
refresh-token reuse and logout, oversized and malformed bodies, pagination bounds, and the password
reset answering 202 for unknown addresses. Emails are lowercased at registration, so a case variant
cannot create a second account.

**Delivered.** `test/security.e2e-spec.ts`, 15 tests.

- **Every route outside a public list answers an anonymous caller with 401.** The routes are read
  from Express itself, so a controller added later is covered without editing the test; a second
  test fails if the public list names a route that no longer exists.
- **Mass assignment, eight cases.** A valid body plus one field only the server may set (a role or
  credits at registration, another buyer or a status on a reservation, another organization on an
  event, publishing through an edit, inventory on a tier) must be **refused with 400**, naming the
  field, and nothing may be written.
- **Prototype pollution.** `__proto__` and `constructor.prototype` in a body, and `__proto__` in a
  query string, change no object and give the account no role.
- **SQL in a name is stored as text**, because every query is parameterized.

**Finding.** A body carrying `__proto__` or `constructor` is **accepted, not refused**: the one
exception to `forbidNonWhitelisted`. `class-transformer` skips those two keys outright as its own
pollution guard, so they never reach the whitelist check. The outcome is safe (the instance keeps
its prototype, no role is set, `Object.prototype` is untouched), so the test pins the safe outcome
instead of a 400, and nothing was changed. Refusing them would need a custom check before the pipe.

**Verified.** Two deliberate breaks, each caught: a controller without `@UseGuards(JwtAuthGuard)`
(the route-wide 401 test failed, as did the two reservation mass-assignment cases), and
`forbidNonWhitelisted` turned off (the mass-assignment cases failed).

## 8. Slice 6 — coverage as a map

`npm run test:cov` and `npm run test:e2e:cov` now report every file under `src/`, so code that no
test loads shows up as 0% instead of vanishing from the report. The two maps were merged once with
`istanbul-lib-coverage` to read the gaps; no threshold was set, because a threshold turns the number
into the goal.

| Run | Lines | Branches | Functions |
| --- | --- | --- | --- |
| Unit alone | 23.3% | 27.4% | 23.7% |
| E2E alone | 90.1% | 68.0% | 94.2% |
| **Merged** | **92.6%** | **74.0%** | **96.6%** |

The e2e coverage is real because `createTestApp` boots the application inside the Vitest worker, so
v8 sees the code the requests run.

The number was not the useful part; the list of uncovered lines was. Every gap was read and
decided:

- **Tested now, because the gap was a real rule:** an expired refresh token is refused (it was
  never tested, only reuse and unknown tokens were); renaming a tier to a name its event already
  uses is a 409 (only the create path was tested); and the health endpoint answers 503 when the
  database is down but keeps serving, degraded, when only Redis is (a unit test, because Phase 10
  will use this endpoint for container readiness; it brings the unit total to 101).
- **Not tested, by design:** `main.ts`, because everything it configures lives in `configureApp`,
  which every e2e app runs; the schedulers and the outbox processor, because `createTestApp`
  replaces them so suites drive the work directly and deterministically; and the rethrow of an
  unrecognised database error in each service, which is meant to stay a 500 (the pattern is
  unit-tested once, in `AuthService`).
- **Unreachable by a constraint or by the API:** an `ORGANIZER` without an organization (refused by
  `users_organizer_has_organization`, which slice 2 proves), and a row vanishing between two
  queries of one request, when no endpoint deletes tiers or users.
- **Left for later:** `scripts/seed-admin.ts` is run by hand; it earns a test at Phase 12, when a
  deployment runs it.

The three new tests were each seen failing against code broken the one way they guard: the expiry
check removed from refresh rotation, the unique violation left untranslated on rename, and the
health endpoint serving with the database down. Counting the reset test in section 9, 25
deliberate breaks were made during the phase (11 unit, 14 e2e), and every one was caught.

## 9. Found along the way: a flaky test older than the phase

The final full run failed one test, `honours only the newest link` in the password reset suite,
which had passed in every earlier run. It sends two reset links, waits for two emails, and read the
newest according to Mailpit's sort order; that time "newest" was the first email.

A probe settled it: five pairs of emails sent 150 ms apart to Mailpit, and in one pair the second
was stamped 0.7 s *before* the first, so Mailpit listed them reversed. Mailpit sorts by its own
receive time, and on this machine those stamps do not always follow send order. It is the same
family as Phase 7's finding, where timestamps from Docker's WSL2 VM stepped backwards; the exact
mechanism here was not pinned down. The test now takes whichever token differs from the first,
whatever the order, was seen failing when older links are not killed, and passed twice in its
suite. It is the only test that reads more than one email.

## 10. What to carry forward

- **Tests that share infrastructure with development are not isolated, whatever the code says.**
  Six separate annoyances recorded across Phases 6 to 8 had one cause. Throwaway containers plus a
  hermetic environment removed all six at once.
- **A library's default can silently undo a decision the project made on purpose.** `compose.yaml`
  binds to loopback for a reason; Testcontainers binds to every interface, and nothing said so until
  its source was read and `docker ps` was checked.
- **A readiness check can say "ready" for the wrong server.** `pg_isready` over the socket answers
  for the image's temporary init server. Check the way the client will connect.
- **A strict guard needs its noise classified by shape first.** TypeORM's diff against a Knex schema
  is 67 statements of noise; once that noise was understood, "anything else is drift" became a
  guard with no false positives. The same idea, a registry, turns "remember to add a test for the
  new constraint" into a failing test.
- **Test what the code decides; fake only what it talks to.** DI is the seam for that. Mocking an
  `EntityManager` would only restate the code, so services whose logic is SQL are tested against
  the real database.
- **A race test that passes against correct code is the result, once it has been seen failing.**
  The four HTTP races passed first time; removing a lock or a `WHERE` guard is what proved they
  test something. And one of them proved less than it claimed until its data left the lock as the
  only thing that could stop the race.
- **A test that fails only under load is already flaky.** Heavy work inside an `it` sits under a
  5-second default; the break proofs loaded the machine enough to show it.
- **A safe outcome is not always the outcome you expected.** `__proto__` is dropped, not refused.
  Pin the property that matters (nothing is polluted, no role is set), not the mechanism.
- **At 92% coverage, the list found two untested rules that the number hid.**
- **Never order by a clock you do not own, in tests either.** Phase 7 learned it for the outbox;
  Phase 9 met it again in Mailpit's inbox.

## 11. Deliberately still open

- **The e2e run takes about 12.5 minutes**, with 270 s of module import summed across files and
  each suite booting its own application. Not optimised; measure before changing anything.
- **The browser tests still run on the development stack.**
- **Image tags are duplicated** between `compose.yaml` and `test/global-setup.ts`; bump them
  together.
- **The loopback binding is machine configuration**, not repository code. CI at Phase 12 runs on a
  throwaway Linux VM, where the trade is different; decide there.
- **`npm audit`:** moderate advisories through `testcontainers` (above), plus those that predate
  this phase (the Express 5 chain, `vite`, `source-map-js`).
- **`__proto__` and `constructor` are the one exception to `forbidNonWhitelisted`**, recorded in
  slice 5.
- **Some overlap:** the security suite's two inventory cases repeat checks `ticket-types.e2e-spec.ts`
  already had; kept so the mass-assignment table reads as one list.
- **The README beyond its test section** still describes Phase 2.
- **This document is the reasoning version.** Under the docs convention it becomes code-only once
  the phase is committed, pointing back to that commit.
