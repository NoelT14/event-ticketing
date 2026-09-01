# Phase 1 — Authentication and Database Fundamentals

Working document for Phase 1. Each slice gets its section here: the design first,
then the implementation notes as it is built. `CLAUDE.md` stays the source of
truth for locked decisions; this file is where the reasoning lives.

**Rule for this phase:** write the migration first, then the entity. Knex owns
the schema; TypeORM only describes it.

## Slices

| # | Slice | Ships | Status |
| --- | --- | --- | --- |
| 0 | Design brief | Decisions, schema, endpoint contracts | approved |
| 1 | Users and registration | `users` migration, `User` entity, argon2id, `POST /auth/register` | done |
| 2 | Login and access tokens | `POST /auth/login`, `JwtAuthGuard`, `GET /auth/me` | done |
| 3 | Refresh, rotation, reuse detection | `refresh_tokens` migration, first relationship, first transaction, `POST /auth/refresh` | done |
| 4 | Logout and hardening | `POST /auth/logout`, negative security tests | done |

---

# Slice 0 — Design brief

No code. This section exists because the spec requires the concepts to be
understood before the implementation, and because several choices below are
expensive to reverse once tokens are in circulation.

## 1. Sessions versus stateless authentication

**Server-side sessions.** The server generates an opaque session id, keeps the
real state (which user, when it expires) in a store, and sends the id to the
browser in a cookie. Every request looks the session up.

- Revocation is instant. Delete the row and the next request fails.
- The state is always current. A role change takes effect immediately.
- Every single request pays a lookup, and that store becomes a dependency every
  instance of the API must share. Scaling horizontally means Redis or sticky
  sessions.

**Stateless tokens (JWT).** The server signs a token containing claims and
stores nothing. Every request verifies the signature and the expiry.

- No lookup, no shared store. Any instance can verify any token.
- **It cannot be revoked.** Until it expires, a stolen token is valid. Logging
  out does not invalidate it; it only makes the client forget it.
- Claims go stale. A user demoted a minute ago still carries the old claim.

Neither is right on its own. Sessions put a database read on the hot path;
stateless tokens give up revocation, which is not acceptable for credentials
that live for days.

**What we build is the standard resolution of that tradeoff:** a short-lived
stateless *access* token for ordinary API calls, and a long-lived stateful
*refresh* token that exists precisely so there is something to revoke. Normal
requests stay fast and stateless. The one operation that must be revocable, the
renewal of a session, is the only one that touches the database.

Be honest about what this costs: **our access token is genuinely unrevocable for
up to its lifetime.** Banning a user does not eject them instantly; it stops
them at the next refresh. That window is the price of the fast path, and it is
why the access token lifetime is short. If instant revocation is ever required,
it needs a denylist checked on every request, which puts the lookup back. Redis
in Phase 5 would be where that lives.

## 2. Password hashing versus encryption

**Encryption is reversible by design.** It exists so someone holding the key can
recover the plaintext. If passwords were encrypted, a breach that exposes the
key exposes every password, and the key has to live somewhere the application
can read it. Encryption is the wrong tool because we never need the original
password back.

**Hashing is one way.** We only ever need to answer "does this submitted
password match?", which a hash answers without storing the secret.

But an ordinary hash is also wrong. SHA-256 is built to be *fast*, and speed is
exactly what an offline attacker wants: given a leaked table, a GPU tries
billions of candidates per second.

**Password hashing functions are deliberately slow and memory hard.** argon2id
takes a time cost, a memory cost and a parallelism factor. Memory hardness is
the part that matters most: it defeats GPUs and custom hardware, because memory
is expensive to replicate in parallel in a way that raw arithmetic is not.

**Salt** is a unique random value per password. It stops precomputation
(rainbow tables) and ensures two users who chose the same password do not get
the same stored hash, so cracking one does not crack the other. argon2 generates
the salt itself and embeds it, along with the parameters, in its encoded output
string, so there is no separate salt column and no salt handling to get wrong.

**argon2id** is the hybrid variant: argon2i's resistance to side-channel attacks
combined with argon2d's resistance to GPU cracking. It is the current OWASP and
RFC 9106 recommendation.

Practical rules that follow: never log a password, never return it, never
include it in a default entity selection, and always compare using the library's
verify function rather than comparing strings ourselves.

## 3. Access token design

- **A signed JWT**, HS256. One service holds one secret, so symmetric signing is
  the simple correct choice. RS256 matters when some other party must *verify*
  without being able to *mint*; if Phase 8 splits services, revisit it there.
- **Minimal claims: `sub` (the user id), `iat`, `exp`.** Nothing else.
- **A JWT is signed, not encrypted.** The payload is base64, not secret. Anyone
  holding the token can read every claim. So it carries no personal data and no
  secrets, only an identifier.
- **Lifetime 15 minutes**, because it cannot be revoked. The lifetime *is* the
  exposure window for a stolen token.
- **Identity comes from the verified token and nothing else.** Never from a body
  field, query parameter or header the client controls. This is where the
  project rule "never trust client-provided user IDs" becomes concrete: the
  guard puts the authenticated user on the request, and handlers read only that.
- The verifier must **pin the expected algorithm** rather than trusting the
  token's own header. Accepting the header's algorithm is the classic JWT
  vulnerability: an attacker sets `alg: none`, or downgrades an RS256 setup to
  HS256 and signs with the public key as the secret.

## 4. Refresh token design

- **Not a JWT. An opaque random value**, 32 bytes from a cryptographic random
  source, base64url encoded.
- **Why not a JWT:** a JWT validates itself, which is the one property we must
  not have here. The refresh token's entire purpose is to be checked against a
  row we control, because that row is our revocation point. Being opaque also
  means it carries no information at all, so there is nothing to read out of it.
- **Stored hashed, with SHA-256.** A database leak, whether from SQL injection,
  a stolen backup or an over-privileged human, then yields no usable
  credentials.
- **Why SHA-256 here but argon2id for passwords?** Because slow hashing exists
  to compensate for *low entropy*. Human passwords are guessable, so we make
  each guess expensive. A 256-bit random value is not guessable at any speed, so
  the slowness buys nothing and we would be paying it on every refresh. Matching
  the hash to the threat, rather than applying one rule everywhere, is the point
  worth taking from this.
- **Absolute expiry of 7 days**, stored on the row. This is the backstop that
  bounds every failure mode below.
- **`family_id`** groups every token descended from a single login, so an entire
  lineage can be revoked in one statement.

## 5. Why rotation exists, and what reuse detection buys

Without rotation, a refresh token is a bearer credential valid for a week. Steal
it and you have a week of access, and nobody can tell.

**Rotation:** every refresh consumes the presented token and issues a new one.
The old token is marked revoked in the same transaction that issues its
replacement.

That single change creates a signal that did not exist before:

> If an already-consumed token is presented again, two parties hold that token.

One of them is an attacker; we cannot tell which. So we **revoke the whole
family**. The legitimate user is logged out and signs in again. The attacker is
locked out, and their theft has been converted from silent long-term access into
a contained, detected event.

This is the real gain, and it is worth being precise about it: **rotation does
not prevent theft. Reuse detection makes theft detectable and containable.**

Its limitation is equally worth stating. Detection only fires if the stolen
token is actually used a second time. If an attacker steals a token and the real
user never refreshes again, nothing trips. Absolute expiry is what bounds that
case.

## 6. Where tokens are stored on the client

- **`localStorage` is rejected.** Any JavaScript running on the page can read
  it. A single XSS exfiltrates the token, and it persists on disk for later.
- **The access token lives in memory**, a variable held by the app. It does not
  survive a page reload, which is fine because the refresh token restores the
  session. XSS can still read it while the page is running, but there is nothing
  persisted to steal afterwards.
- **The refresh token lives in an `HttpOnly` cookie**, which JavaScript cannot
  read at all, so XSS cannot exfiltrate it. Cookies are attached automatically
  by the browser, which introduces CSRF instead, so it is constrained:

| Attribute | Purpose |
| --- | --- |
| `HttpOnly` | JavaScript cannot read the cookie |
| `Secure` | Sent over HTTPS only |
| `SameSite=Strict` | Not sent on cross-site requests: the CSRF defence |
| `Path=/api/v1/auth/refresh` | Not attached to every API call, only where it is needed |

The split is coherent rather than arbitrary: the token used on *every* request
goes where XSS cannot persist it, and the long-lived one goes where XSS cannot
read it, with CSRF handled by `SameSite` because it is needed at exactly one
endpoint.

Because the browser sees one origin already (the Vite proxy now, Nginx in
Phase 11), this is a first-party cookie and `SameSite=Strict` costs us nothing.

Two things to verify during slice 3 rather than assume: whether `Secure`
cookies are accepted over `http://localhost` in the target browsers (modern
Chrome and Firefox treat localhost as a secure context, but this must be
confirmed, not trusted), and that Express 5 needs `cookie-parser` before
`request.cookies` is populated.

## 7. Security risks and what addresses each

| Risk | What stops it |
| --- | --- |
| Offline cracking after a database leak | argon2id, memory hard, unique embedded salt |
| Brute force / credential stuffing on login | argon2id cost per attempt; rate limiting still open, see below |
| User enumeration on login | Identical response and similar timing for unknown email and wrong password |
| Token theft via XSS | Access token in memory, refresh token `HttpOnly` |
| CSRF on refresh | `SameSite=Strict`, path-scoped cookie |
| Refresh token replay | Rotation plus reuse detection plus family revocation |
| Stolen access token | 15 minute lifetime bounds the window |
| Token forgery | Signed JWT, pinned algorithm, strong secret validated at boot |
| Mass assignment (a client posting `role`) | `ValidationPipe` `whitelist`, already in place from Phase 0 |
| Internals leaked in errors | Global exception filter, already in place from Phase 0 |
| Secrets in logs | Never log passwords or tokens; the filter logs stacks, not request bodies |

The JWT secret is validated at boot like every other variable, with a minimum
length so a short or placeholder value fails immediately rather than silently
weakening every token.

**Login must not reveal whether an email exists.** Same status, same message,
and comparable timing whether the account is missing or the password is wrong.
This means verifying against a dummy hash when the user is not found, so the
response time does not distinguish the two cases.

## 8. Decisions locked for Phase 1

| Decision | Choice | Why |
| --- | --- | --- |
| Password hashing | `@node-rs/argon2`, argon2id | Prebuilt binaries for `win32-x64-msvc` and `linux-arm64-gnu`, so it installs on Windows now and on Oracle's ARM free tier in Phase 12, avoiding node-gyp |
| Guard | Hand-written `JwtAuthGuard` with `@nestjs/jwt` | Passport adds two dependencies and hides the extraction and verification this phase exists to teach. One strategy does not justify the abstraction |
| `role` column | Deferred to Phase 2 | Phase 1 implements no authorization; a column nothing reads is dead code. Phase 2 gets a real `ALTER TABLE` to write |
| Access token | JWT, HS256, 15 minutes, claims `sub`/`iat`/`exp` | Short because unrevocable; minimal because readable |
| Refresh token | Opaque 32 random bytes, SHA-256 hashed at rest, 7 days | Must be checkable against a row so it can be revoked |
| Email storage | Normalised to lowercase on write, plain unique index | Simpler than `citext` or a functional index; loses display casing, which does not matter for email |
| Token transport | Access token in the response body, refresh token in an `HttpOnly` cookie | See section 6 |

Everything above is additionally recorded in `CLAUDE.md` where it changes a
locked decision.

## 9. Schema

Design only. The migrations are written in slices 1 and 3.

### `users` (slice 1)

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `uuid` | primary key, default `gen_random_uuid()` |
| `email` | `text` | not null, **unique**, stored lowercase |
| `password_hash` | `text` | not null, argon2id encoded string (carries its own salt and parameters) |
| `created_at` | `timestamptz` | not null, default `now()` |
| `updated_at` | `timestamptz` | not null, default `now()` |

No `role` column until Phase 2. No `organization_id`: the user to organization
cardinality is still an open question in `CLAUDE.md` and must not be guessed.

The unique constraint on `email` is the real guard against duplicate accounts.
Checking first and then inserting is a race; two concurrent registrations can
both pass the check. The database constraint is what actually holds, and slice 1
maps its violation (`23505`) to a 409. That is the deferred work Phase 0 parked
until "the first constraint exists".

### `refresh_tokens` (slice 3)

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `uuid` | primary key, default `gen_random_uuid()` |
| `user_id` | `uuid` | not null, references `users(id)` on delete cascade |
| `token_hash` | `text` | not null, **unique**, SHA-256 of the opaque token |
| `family_id` | `uuid` | not null, groups one login lineage |
| `expires_at` | `timestamptz` | not null |
| `revoked_at` | `timestamptz` | nullable |
| `created_at` | `timestamptz` | not null, default `now()` |

Indexes: the unique index on `token_hash` is also the lookup path; plus an index
on `family_id` for revoking a lineage, and on `user_id`.

One nullable `revoked_at` covers both cases, which keeps the state machine
small. On refresh:

- no row for this hash → invalid, reject
- `revoked_at` is set → **reuse detected**, revoke the entire family, reject
- `expires_at` has passed → invalid, reject
- otherwise → revoke this row and issue a replacement in the same family,
  **inside one transaction**

That transaction is the first in the project, and it is required: issuing the
new token and revoking the old one must both happen or neither, or a crash
between them either locks the user out or leaves two live tokens.

## 10. Endpoint contracts

All under the `/api/v1` prefix. Errors use the Phase 0 envelope.

| Endpoint | Request | Success | Notable failures |
| --- | --- | --- | --- |
| `POST /auth/register` | `{ email, password }` | `201` with `{ id, email }` | `400` validation with `details`, `409` email taken |
| `POST /auth/login` | `{ email, password }` | `200` with `{ accessToken, expiresIn }` plus refresh cookie | `401` identical for unknown email and wrong password |
| `POST /auth/refresh` | refresh cookie only | `200` with a new `{ accessToken, expiresIn }` plus a rotated cookie | `401` missing, unknown, expired; `401` and family revoked on reuse |
| `POST /auth/logout` | refresh cookie only | `204`, cookie cleared, family revoked | `204` even if already logged out (idempotent) |
| `GET /auth/me` | `Authorization: Bearer` | `200` with `{ id, email }` | `401` missing, malformed or expired token |

Password policy for registration: minimum length 12, no composition rules.
Length dominates entropy, and composition rules push people toward predictable
substitutions. A maximum (say 128) exists only to bound hashing work, since
argon2 cost scales with input handling.

## 11. Open items to confirm before slice 1

1. **Does `POST /auth/register` return tokens, or only create the account?**
   Proposal: create only, then the client calls login. Each endpoint does one
   thing and both are independently testable. Auto-login is more convenient and
   very common; say if you prefer it.
2. **Is `409 email already taken` acceptable?** It is standard and good
   usability, but it does leak whether an address is registered. The
   alternative, always returning 201 and sending a confirmation email, needs
   email infrastructure that does not exist until Phase 6. Proposal: accept the
   409 for now and note the tradeoff.
3. **Rate limiting on login.** The spec places it in security stage 3, but
   brute force protection on a login endpoint is arguably stage 2. Proposal:
   defer it, and revisit when Redis lands in Phase 5, since a per-instance
   in-memory limiter is close to useless once there is more than one instance.

---

# Slice 1 — Users and registration

**Done and verified, 2026-08-30.** The code is not reproduced here: it lives in
the files below, so this section cannot drift out of sync with it. What stays is
the reasoning, and the record of what proved it works.

| File | Purpose |
| --- | --- |
| `db/migrations/20260830110320_create_users.cjs` | The `users` table |
| `src/users/user.entity.ts` | `User`, mapped to `users` |
| `src/users/users.service.ts` | `create` only; `findByEmail` waits for login |
| `src/users/users.module.ts` | Registers the entity with `forFeature` |
| `src/auth/password.service.ts` | argon2id hash and verify |
| `src/auth/auth.service.ts` | Registration, and the constraint translation |
| `src/auth/auth.controller.ts` | `POST /api/v1/auth/register` |
| `src/auth/auth.module.ts` | Wiring; depends on `UsersModule` |
| `src/auth/dto/register.dto.ts` | Validation and email normalisation |
| `src/auth/dto/user.response.ts` | `UserResponse` and the explicit mapper |
| `src/database/postgres-error.ts` | `isUniqueViolation`, reusable from Phase 3 |
| `src/auth/password.service.spec.ts` | 4 unit tests |
| `test/auth-register.e2e-spec.ts` | 8 end-to-end tests |

Feature modules ended up directly under `src/`, next to `health`, rather than in
a `src/modules/` subfolder. That is what the Nest CLI generates and it matches
the existing layout. Worth revisiting only if the top level gets noisy in
Phase 3.

## The three open items, resolved

1. **Register creates the account only**, it does not return tokens. Each
   endpoint does one thing, and registration and login stay independently
   testable.
2. **`409` on a duplicate email is accepted.** It does leak whether an address is
   registered. The alternative, always answering `201` and sending a
   confirmation email, needs mail infrastructure that does not exist until
   Phase 6. A known tradeoff, not an oversight.
3. **No rate limiting yet.** Revisited when Redis lands in Phase 5, because an
   in-memory limiter stops being meaningful the moment there is more than one
   instance.

## Why it is built this way

**The unique constraint decides, not a pre-check.** Registration does not ask
"does this email exist?" before inserting. Two concurrent registrations can both
pass such a check and both proceed; the check only narrows the race, it never
closes it. The constraint is the only thing that actually holds, so the insert
runs and the failure is translated. This is the first appearance of the idea
Phase 4 is built on.

**The password is hashed even when the insert will fail.** Skipping the work for
an address we suspect is taken would make registration measurably faster for
existing accounts, which is a timing oracle for enumerating users.

**`select: false` alone would not have been enough.** It keeps the hash out of
queries, but the object built in memory still holds the hash assigned before
saving, so returning the entity straight from a controller would serialise it.
The explicit `toUserResponse` mapper is the actual protection: nothing reaches a
client unless it is named there, so adding a column later cannot silently expose
it. Two e2e tests pin this, including one asserting the response body contains
neither the password nor the string `argon2`.

**Unique violations are translated in the service, not the global filter.** This
revises the Phase 0 plan. The filter cannot know what a constraint *means*, so
the best it could produce is a vague "something already exists", and naming the
constraint would leak schema detail. An unrecognised unique violation stays a
500, which is honest: it means an unanticipated constraint was hit, and that is
a bug.

**Email is normalised in the DTO**, at the boundary, so it happens once rather
than in every service that touches an email. class-transformer runs before
class-validator, so `@IsEmail` checks the already-normalised value.

**`text`, not `varchar(n)`.** Identical in Postgres storage and performance;
length is a validation concern that belongs in the DTO, where breaking it
returns a 400 rather than a database error, and where changing it needs no
migration.

**The unique index is named explicitly.** The service matches on a name we chose
rather than one the tool happened to generate.

**The entity mirrors the schema even where TypeORM does not enforce it.**
`unique: true` on `email` creates nothing, because `synchronize` is off, but
keeping the entity an accurate description of the table is what will make the
drift check planned in `CLAUDE.md` meaningful.

**A caveat carried forward:** `@UpdateDateColumn` only fires when TypeORM saves.
A raw SQL `UPDATE`, which the amended rules allow, will not bump `updated_at`.
If raw updates to this table ever appear, a database trigger becomes the correct
answer. Not built now, because nothing does that yet.

## Corrections made while applying

Sections 1 to 8 were written by hand by the owner. Six things needed fixing,
recorded because most are worth recognising again:

1. **`throw error` sat outside the `catch` block**, paired with a stray
   `import { error } from 'console'` that an editor completion had inserted. Any
   failure other than a duplicate email was swallowed, and the code then threw
   the `console.error` *function*. TypeScript could not catch it precisely
   because the accidental import made the name resolve.
2. **The primary key was `bigIncrements`, not `uuid`.** `CLAUDE.md` locks UUID
   from `gen_random_uuid()`, and `CLAUDE.md` wins on conflict. Beyond the rule,
   sequential integer ids make enumeration trivial, and Phase 2 is specifically
   about IDOR and BOLA. Reverted in both the migration and the entity.
3. **`password.service.ts` imported `argon2`**, the node-gyp package, rather than
   the chosen `@node-rs/argon2`, and neither was actually installed.
4. **`auth.module.ts` referenced `UserModule` and `AuthController`** without
   importing either, and the class is `UsersModule`, not `UserModule`.
5. **The migration had no `// @ts-check`, `'use strict'` or JSDoc `@param`**, so
   `npm run typecheck:db`, which exists precisely to check these files, was
   silently doing nothing for it.
6. **`user.service.ts` and `user.module.ts` exported `UsersService` and
   `UsersModule`.** The files were renamed to `users.service.ts` and
   `users.module.ts` so the names match their classes. `user.entity.ts` is
   correctly singular, because the class is `User`.

## What verified it

- `npm run db:up`, then `\d users`: uuid primary key defaulting to
  `gen_random_uuid()`, both timestamps `timestamptz`, and the
  `users_email_unique` constraint present under the name the service matches on.
- `npm run db:down` then `db:up` again: the migration reverses cleanly and
  reapplies.
- `typecheck`, `typecheck:db` and `lint` clean.
- 24 unit tests and 14 end-to-end tests passing.
- Live requests against the running API: a registration returning a real uuid, a
  differently-cased duplicate returning 409, a bad email and short password
  returning 400 with per-field `details`, and `role: 'ADMIN'` rejected with
  `property role should not exist`.
- `SELECT` on the table showing `$argon2id$v=19$m=19456,t=2,p=1$...`, confirming
  both the algorithm and the OWASP cost parameters in the value actually stored.

## Carried into slice 2

- `PasswordService.verify` is written and unit tested but nothing calls it yet.
  Login is its first consumer.
- `UsersService` needs `findByEmail`, and it must `addSelect` the password hash,
  since `select: false` excludes it by default.
- `UserResponse` and `toUserResponse` get reused by `GET /auth/me`.

# Slice 2 — Login and access tokens

**Done and verified, 2026-08-30.** The code is not reproduced here: it lives in
the files below. What stays is the reasoning and the record.

| File | Purpose |
| --- | --- |
| `src/config/auth.config.ts` | `jwtSecret`, `accessTtlSeconds` |
| `src/auth/access-token.service.ts` | Signs and verifies; payload guard |
| `src/auth/jwt-auth.guard.ts` | Bearer extraction, verification, identity attach |
| `src/auth/current-user-id.decorator.ts` | `@CurrentUserId()` |
| `src/auth/authenticated-request.ts` | `AuthenticatedRequest` |
| `src/auth/dto/login.dto.ts` | Login validation and email normalisation |
| `src/auth/auth.service.ts` | `login`, `me` |
| `src/auth/auth.controller.ts` | `POST /auth/login`, `GET /auth/me` |
| `src/auth/auth.module.ts` | `JwtModule.registerAsync`, providers, exports |
| `src/users/users.service.ts` | `findByEmailWithPasswordHash`, `findById` |
| `src/auth/password.service.ts` | `onModuleInit` dummy hash, `verifyAgainst` |
| `src/auth/access-token.service.spec.ts` | 6 unit tests |
| `test/auth-login.e2e-spec.ts` | 8 end-to-end tests |

New environment variables: `JWT_SECRET` (64 random characters, generated) and
`JWT_ACCESS_TTL_SECONDS=900`. New dependency: `@nestjs/jwt` 12.0.1.

## Why it is built this way

**`algorithms: ['HS256']` in `verifyOptions` is the most important line in the
slice.** Without it the verifier trusts the algorithm named in the token's own
header, which is the classic JWT forgery: send `alg: none` and drop the
signature, or take an RS256 setup and re-sign with HS256 using the public key as
the shared secret. Two tests exist purely to prove that line works, one unit and
one end-to-end. Remove the pin and both fail.

**The payload carries only `sub`.** A JWT is signed, not encrypted; anyone
holding it can base64-decode the body. Verified by decoding a live token: it
holds `sub`, `iat` and `exp` and nothing else.

**A valid signature only proves we issued it.** `AccessTokenService.verify`
still checks the payload shape, so a token with no usable subject cannot become
`undefined` posing as an identity later. One unit test signs `{ role: 'ADMIN' }`
with the real secret and asserts it is rejected.

**Login equalises timing, not just messages.** Identical text is not enough on
its own: if an unknown account returns in microseconds while a wrong password
takes 40 ms, the timing still answers "does this address have an account?". So
when no user is found, `verifyAgainst` runs argon2 against a throwaway hash of
identical cost, generated at boot.

**The guard is the only place an identity enters a request.** Nothing downstream
may read a user id from a body, query or header. That is what makes "never trust
the client" structural rather than a rule to remember.

**`@CurrentUserId()` throws a 500 when the guard is missing.** A forgotten
`@UseGuards` is our wiring bug, not a client error, so it fails loudly instead of
handing the handler `undefined` and letting an unauthenticated request be
treated as somebody.

**`LoginDto` has no `@MinLength`**, unlike register. Enforcing the policy at
login would answer "is this even the right shape?" with a 400 instead of a 401,
leaking the rules and separating a malformed attempt from a wrong one.

**`findById` does not select the password hash**, so `GET /auth/me` cannot leak
it even if someone later returns the entity directly by mistake. Only
`findByEmailWithPasswordHash` pulls it, and it is named so the call site is
obvious.

## What verified it

- `typecheck`, `typecheck:db`, `lint` clean. The `expiresIn` typing risk flagged
  in the draft did not materialise: a plain number of seconds is accepted.
- **32 unit tests** and **22 end-to-end tests** passing.
- Boot rejected an 8 character `JWT_SECRET` and a `JWT_ACCESS_TTL_SECONDS` of
  99999, each with a readable message and exit code 1.
- Live flow: register, log in with a differently-cased email, decode the token
  (`sub`, `iat`, `exp`; lifetime exactly 900 seconds), call `/auth/me` with it,
  then without a header (401 "Missing access token"), then with the last
  character changed (401 "Invalid access token").
- Wrong password and unknown account returned byte-identical bodies apart from
  the timestamp.
- **Timing measured, not assumed**, 5 runs each: wrong password 41.1 ms,
  unknown account 35.7 ms. Without the dummy-hash path the unknown account would
  return in roughly 1 ms, so the signal an attacker needs is gone. The residual
  gap is the real row fetch on the found-user path; it sits inside network noise
  rather than being a clean 40x tell.

## Carried into slice 3

- The refresh token, its cookie, and logout. Until then a session dies on page
  reload, which is expected: the refresh token is what restores it.
- `JwtAuthGuard` and `AccessTokenService` are exported from `AuthModule` because
  Phase 2 and Phase 3 modules will protect their own routes with them.
- The frontend still only calls `/health`. A login form waits until slice 3,
  when a session can actually survive a reload.

# Slice 3 — Refresh, rotation, reuse detection

**Done and verified, 2026-08-30.** Written straight into the source rather than
drafted here first. The code is not reproduced below; this is the reasoning and
the record.

| File | Purpose |
| --- | --- |
| `db/migrations/20260830171456_create_refresh_tokens.cjs` | The `refresh_tokens` table |
| `src/auth/refresh-token.entity.ts` | First entity relationship: `@ManyToOne` to `User` |
| `src/auth/refresh-token.service.ts` | Issue, rotate, revoke family. First transaction |
| `src/auth/refresh-cookie.ts` | Cookie set/clear/read, and its attributes |
| `src/auth/auth.service.ts` | `login` now issues a session; `refresh` added |
| `src/auth/auth.controller.ts` | `POST /auth/refresh` |
| `src/app.setup.ts` | `cookie-parser`, so `request.cookies` exists |
| `test/auth-refresh.e2e-spec.ts` | 10 end-to-end tests, shared with slice 4 |

New environment variable: `REFRESH_TOKEN_TTL_DAYS=7`. New dependency:
`cookie-parser` and its types.

## Why it is built this way

**The refresh token is opaque, and hashed with SHA-256 at rest.** Not a JWT,
because a JWT validates itself and the entire point of this credential is that a
row we control decides whether it is still valid. Hashed, because a database
leak should not hand over usable sessions. SHA-256 rather than argon2 because
slow hashing exists to compensate for low entropy, and 32 random bytes have
none of that problem. Verified: the stored value is 64 hex characters and does
not contain the token.

**The rejection is thrown outside the transaction.** This is the subtle part. On
reuse we revoke the entire family and then reject, so if the rejection were
thrown from inside `rotate`'s transaction, the rollback would undo the very
revocation that detection exists to perform. `rotate` therefore returns a
`RotationOutcome` discriminated union and `AuthService.refresh` throws after the
transaction has committed. An end-to-end test pins this by asserting that the
*currently valid* token is also dead after a replay, which only holds if the
revocation persisted.

**`SELECT ... FOR UPDATE` on the presented token.** Without it, two concurrent
refreshes of the same token could both read it as unused and both rotate,
defeating detection. `lock: { mode: 'pessimistic_write' }` serialises them.
Phase 4 revisits this properly and compares it against the atomic conditional
update.

**One nullable `revoked_at` covers both states**, rotation-consumed and
explicitly revoked, which keeps the state machine small. `family_id` groups a
lineage so it can die in one statement.

**Cookie attributes:** `HttpOnly` so script cannot read it, `Secure`,
`SameSite=Strict` as the CSRF defence, and `Path=/api/v1/auth`. The path is
`/auth` rather than `/auth/refresh` because logout needs the cookie too; it is
still kept off every other API call. All four asserted in a test.

## The bug this slice produced

The first implementation used a lock-free atomic claim:

```
UPDATE refresh_tokens SET revoked_at = now()
 WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()
RETURNING user_id, family_id
```

Every refresh returned 401, and the token was revoked anyway. The cause is in
TypeORM's Postgres driver:

```js
case "DELETE":
case "UPDATE":
    result.raw = [raw.rows, raw.rowCount];
    break;
default:
    result.raw = raw.rows;
```

For `UPDATE ... RETURNING`, `manager.query()` returns a **`[rows, rowCount]`
tuple**, not the rows array. So `claimed.length` was 2, never 1, the code fell
through to the "why did that fail?" branch, found the row it had itself just
revoked, and classified its own successful claim as a replay.

`EntityManager.query<T>(query, parameters?)` does not even expose the
`useStructuredResult` flag that would return `.records`. Rather than depend on a
version-specific tuple shape, the implementation moved to the pessimistic lock
above, which is also more readable and exercises the repository pattern the
spec asks for. Worth remembering generally: **a raw `query()` return shape is
driver-specific, and an assumption about it can fail silently in the direction
of "looks like an attack".**

## What verified it

- `\d refresh_tokens`: uuid primary key, `user_id` foreign key to `users` with
  `ON DELETE CASCADE`, unique `refresh_tokens_token_hash_unique`, indexes on
  `family_id` and `user_id`, both timestamps `timestamptz`.
- `db:down` then `db:up`: batch 2 reverses and reapplies cleanly.
- Live sequence, printed end to end: login gives token A; refresh with A gives
  B; refresh with B gives C; **replaying A returns 401 and C dies with it**. The
  database then showed all three tokens sharing one `family_id`, all revoked.
- Token stored as 64 hex characters, never the plaintext.

# Slice 4 — Logout and hardening

**Done and verified, 2026-08-30.** Small enough that it shares
`test/auth-refresh.e2e-spec.ts` with slice 3.

| File | Purpose |
| --- | --- |
| `src/auth/auth.service.ts` | `logout` revokes the family |
| `src/auth/auth.controller.ts` | `POST /auth/logout` |
| `src/auth/refresh-cookie.ts` | `clearRefreshCookie` |

## Why it is built this way

**Logout revokes the whole family, not just the presented token.** Otherwise a
stolen descendant of the same login would survive the user logging out.

**It is idempotent and returns 204 either way.** No cookie, unknown token,
already logged out: all the same answer. A logout that reports whether it found
a session leaks whether that session existed.

**It clears the cookie with the same attributes it was set with.** A browser
matches on name, path and domain; clearing with a different path silently leaves
the cookie in place.

## The tradeoff this slice makes explicit

There is a test named *"an access token issued before logout still works until
it expires"*, and it asserts a **200**. That is not a defect, it is the design
being honest with itself. The access token is stateless and unrevocable; logout
kills the ability to obtain new ones, and the outstanding one dies on its own
within 15 minutes. Writing it as a passing test means the window is documented
and measured rather than assumed away, and if a future phase adds a denylist
(Redis, Phase 5) this test is what will change.

## What verified it

- Logout returns 204, clears the cookie (`Expires=Thu, 01 Jan 1970`), and the
  refresh token stops working immediately afterwards.
- Logout with no cookie at all also returns 204.
- **32 unit tests** and **32 end-to-end tests** passing; `typecheck`,
  `typecheck:db` and `lint` clean.

# Phase 1 complete

All four slices are done. What exists now: registration, login, a protected
route, refresh with rotation and reuse detection, and logout.

Still open, deliberately:

- **The frontend has no login form.** It still only calls `/health`. The thin
  frontend rule means it exists to exercise API flows, and Phase 2 is where a
  real flow with authorization becomes worth wiring up.
- **Rate limiting on login** waits for Redis in Phase 5, because an in-memory
  limiter stops meaning anything once there is more than one instance.
- **`users.role`** arrives in Phase 2, with a genuine `ALTER TABLE` migration.
- **The access token cannot be revoked** for up to 15 minutes. Accepted, tested,
  and revisited only if a denylist becomes necessary.
