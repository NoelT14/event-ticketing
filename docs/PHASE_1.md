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
| 2 | Login and access tokens | `POST /auth/login`, `JwtAuthGuard`, `GET /auth/me` | **drafted, awaiting review** |
| 3 | Refresh, rotation, reuse detection | `refresh_tokens` migration, first relationship, first transaction, `POST /auth/refresh` | not started |
| 4 | Logout and hardening | `POST /auth/logout`, negative security tests | not started |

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

**Drafted, awaiting review.** Nothing below has been written to the project yet.
On approval it goes into the source tree, gets typechecked, linted and tested,
and then the code blocks are trimmed out, leaving the reasoning and the record.

## What ships

- `POST /api/v1/auth/login`, returning a signed access token.
- A hand-written `JwtAuthGuard`. No Passport, per the locked decision.
- `GET /api/v1/auth/me`, the first protected route.
- A `@CurrentUserId()` decorator: the only way a handler learns who is calling.
- Timing-equalised login, so a wrong password and an unknown account are
  indistinguishable.

One new dependency: `@nestjs/jwt` (it bundles `jsonwebtoken` 9.0.3 and its
types, so nothing else is needed).

**Not in this slice:** the refresh token, its cookie, and logout. Those are
slice 3. Until then a session dies on page reload, which is expected rather than
broken, because the refresh token is what restores it.

## New environment variables

Added to `.env` and `.env.example`:

```
JWT_SECRET=<generate one, see below>
JWT_ACCESS_TTL_SECONDS=900
```

Generate a secret with:

```
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

And in `src/config/env.validation.ts`, on `EnvironmentVariables`:

```ts
  // HS256 is only as strong as this value. A short or guessable secret can be
  // brute-forced offline against a single captured token, after which anyone
  // can mint a token for any user. 32 characters is a floor, not a target.
  @IsString()
  @MinLength(32)
  JWT_SECRET: string;

  @Type(() => Number)
  @IsInt()
  @Min(60)
  @Max(3600)
  JWT_ACCESS_TTL_SECONDS: number;
```

The upper bound matters as much as the lower one. The access token cannot be
revoked, so its lifetime *is* the exposure window for a stolen one; an hour is
the most this design should ever allow.

## 1. The config slice

`backend/src/config/auth.config.ts`

```ts
import { registerAs } from '@nestjs/config';
import { requiredEnv } from './required-env.js';

export const authConfig = registerAs('auth', () => ({
  jwtSecret: requiredEnv('JWT_SECRET'),
  accessTtlSeconds: Number(requiredEnv('JWT_ACCESS_TTL_SECONDS')),
}));
```

Add `authConfig` to the `load` array in `src/app.module.ts`, alongside
`appConfig` and `databaseConfig`.

## 2. Wiring JwtModule

In `backend/src/auth/auth.module.ts`:

```ts
JwtModule.registerAsync({
  imports: [ConfigModule.forFeature(authConfig)],
  inject: [authConfig.KEY],
  useFactory: (auth: ConfigType<typeof authConfig>): JwtModuleOptions => ({
    secret: auth.jwtSecret,
    signOptions: {
      algorithm: 'HS256',
      expiresIn: auth.accessTtlSeconds,
    },
    verifyOptions: {
      // Pinned, and this line is the important one. Without it the verifier
      // trusts the algorithm named in the token's own header, which is the
      // classic JWT forgery: send `alg: none` and drop the signature, or take
      // an RS256 setup and re-sign with HS256 using the public key as the
      // shared secret. Never let the attacker choose the algorithm.
      algorithms: ['HS256'],
    },
  }),
}),
```

## 3. Issuing and verifying tokens

`backend/src/auth/access-token.service.ts`

Signing and verifying live in one place because two callers need them: the login
flow signs, and the guard verifies.

```ts
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { authConfig } from '../config/auth.config.js';

/**
 * Deliberately minimal. A JWT is signed, not encrypted: anyone holding it can
 * base64-decode the payload and read every claim. So it carries an identifier
 * and nothing else, no email and no personal data.
 */
export interface AccessTokenPayload {
  sub: string;
}

export interface IssuedAccessToken {
  accessToken: string;
  expiresIn: number;
}

function isAccessTokenPayload(value: unknown): value is AccessTokenPayload {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as { sub?: unknown };

  return typeof candidate.sub === 'string' && candidate.sub.length > 0;
}

@Injectable()
export class AccessTokenService {
  constructor(
    private readonly jwtService: JwtService,
    @Inject(authConfig.KEY)
    private readonly auth: ConfigType<typeof authConfig>,
  ) {}

  async issue(userId: string): Promise<IssuedAccessToken> {
    const accessToken = await this.jwtService.signAsync({ sub: userId });

    // Returned so the client knows when to refresh, rather than decoding the
    // token to find out. Seconds, matching the `expires_in` convention.
    return { accessToken, expiresIn: this.auth.accessTtlSeconds };
  }

  /**
   * Throws if the token is expired, tampered with, signed with another secret,
   * or signed with an algorithm we do not accept.
   */
  async verify(token: string): Promise<AccessTokenPayload> {
    const payload: unknown = await this.jwtService.verifyAsync(token);

    // A valid signature only proves we issued it. The shape is still checked
    // rather than trusted, so a payload without a usable subject cannot slip
    // through as `undefined` and become an identity later.
    if (!isAccessTokenPayload(payload)) {
      throw new Error('Access token payload has no subject');
    }

    return payload;
  }
}
```

## 4. Reading a user with the password hash

Added to `backend/src/users/users.service.ts`:

```ts
  /**
   * Named for exactly what it does. `passwordHash` is `select: false`, so it
   * only arrives when a query explicitly asks for it, and a call site that
   * pulls a credential into memory should be obvious at a glance.
   */
  async findByEmailWithPasswordHash(email: string): Promise<User | null> {
    return this.usersRepo
      .createQueryBuilder('user')
      .addSelect('user.passwordHash')
      .where('user.email = :email', { email })
      .getOne();
  }

  async findById(id: string): Promise<User | null> {
    return this.usersRepo.findOne({ where: { id } });
  }
```

`findById` does *not* select the hash, so `GET /auth/me` cannot leak it even if
someone later returns the entity directly by mistake.

## 5. Equalising the two failure paths

Added to `backend/src/auth/password.service.ts`:

```ts
import { randomBytes } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';

export class PasswordService implements OnModuleInit {
  private dummyHash: string;

  async onModuleInit(): Promise<void> {
    // A real argon2id hash, at the parameters above, over a random value
    // nobody can ever submit. Computed at boot rather than hardcoded so it can
    // never drift out of step with the cost parameters.
    this.dummyHash = await this.hash(randomBytes(32).toString('base64url'));
  }

  /**
   * Verifies against the stored hash when the account exists, and burns the
   * identical amount of work against a throwaway hash when it does not.
   *
   * Without this, "no such user" returns in microseconds while "wrong
   * password" takes roughly 40 ms. That gap is measurable over the network,
   * and it turns the login form into an oracle for enumerating which email
   * addresses have accounts. Returning the same message is not enough on its
   * own if the timing still answers the question.
   */
  async verifyAgainst(hashed: string | undefined, plain: string): Promise<boolean> {
    const target = hashed ?? this.dummyHash;
    const matches = await argon2Verify(target, plain);

    return hashed === undefined ? false : matches;
  }
}
```

## 6. Login

`backend/src/auth/dto/login.dto.ts`

```ts
import { Transform } from 'class-transformer';
import { IsEmail, IsString, MaxLength } from 'class-validator';

export class LoginDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  @MaxLength(254)
  email: string;

  // No @MinLength here, deliberately, even though registration requires 12.
  // Enforcing the policy on login would answer "is this password even the
  // right shape?" with a 400 instead of a 401, which leaks the rules and
  // separates a malformed attempt from a wrong one. The maximum stays, purely
  // to bound hashing work.
  @IsString()
  @MaxLength(128)
  password: string;
}
```

Added to `backend/src/auth/auth.service.ts`:

```ts
  async login(loginDto: LoginDto): Promise<IssuedAccessToken> {
    const user = await this.usersService.findByEmailWithPasswordHash(loginDto.email);

    const passwordMatches = await this.passwordService.verifyAgainst(
      user?.passwordHash,
      loginDto.password,
    );

    // One status, one message, for both causes. "No account with that email"
    // is friendlier and turns the login form into an account-enumeration tool.
    if (user === null || !passwordMatches) {
      throw new UnauthorizedException('Invalid email or password');
    }

    return this.accessTokenService.issue(user.id);
  }

  async me(userId: string): Promise<UserResponse> {
    const user = await this.usersService.findById(userId);

    // A structurally valid, unexpired token for an account that has since been
    // deleted. Rare, but it is the case that turns into a crash if unhandled.
    if (user === null) {
      throw new UnauthorizedException('Account no longer exists');
    }

    return toUserResponse(user);
  }
```

## 7. The guard

`backend/src/auth/authenticated-request.ts`

```ts
import type { Request } from 'express';

export interface AuthenticatedRequest extends Request {
  authenticatedUserId?: string;
}
```

A local interface rather than global declaration merging on Express's `Request`.
Merging would make `authenticatedUserId` look available on every request in the
codebase, including unprotected ones, which is precisely the wrong impression.

`backend/src/auth/jwt-auth.guard.ts`

```ts
import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { AccessTokenService } from './access-token.service.js';
import type { AuthenticatedRequest } from './authenticated-request.js';

const BEARER_PREFIX = 'Bearer ';

function extractBearerToken(request: AuthenticatedRequest): string | null {
  const header = request.headers.authorization;

  if (typeof header !== 'string' || !header.startsWith(BEARER_PREFIX)) {
    return null;
  }

  const token = header.slice(BEARER_PREFIX.length).trim();

  return token.length > 0 ? token : null;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly accessTokenService: AccessTokenService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = extractBearerToken(request);

    if (token === null) {
      throw new UnauthorizedException('Missing access token');
    }

    try {
      const payload = await this.accessTokenService.verify(token);

      // The single place an identity is ever attached to a request. Nothing
      // downstream may read a user id from a body, a query parameter or a
      // header, which is what makes "never trust the client" enforceable
      // rather than a rule people have to remember.
      request.authenticatedUserId = payload.sub;
    } catch {
      // Expired, tampered, wrong secret, wrong algorithm, malformed: all one
      // response. Telling a client *why* its token failed helps an attacker
      // more than it helps a legitimate user, who simply refreshes.
      throw new UnauthorizedException('Invalid access token');
    }

    return true;
  }
}
```

`ExecutionContext` is the abstraction that lets the same guard work over HTTP,
WebSockets or microservice transports; `switchToHttp()` is us narrowing it to
the one we actually use.

## 8. Reading the authenticated user

`backend/src/auth/current-user-id.decorator.ts`

```ts
import {
  createParamDecorator,
  type ExecutionContext,
  InternalServerErrorException,
} from '@nestjs/common';
import type { AuthenticatedRequest } from './authenticated-request.js';

export const CurrentUserId = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const userId = request.authenticatedUserId;

    if (userId === undefined) {
      // Only reachable when a route uses this decorator without JwtAuthGuard.
      // That is our wiring bug, not a client mistake, so it must fail loudly
      // as a 500 rather than quietly hand the handler `undefined` and let an
      // unauthenticated request be treated as somebody.
      throw new InternalServerErrorException('Route is not protected by JwtAuthGuard');
    }

    return userId;
  },
);
```

That guard clause is small but it is the difference between a forgotten
`@UseGuards` being an obvious 500 in testing and being a silent authorization
hole in production.

## 9. Controller and module

Added to `backend/src/auth/auth.controller.ts`:

```ts
  // Nest defaults POST to 201. Login creates nothing, so it answers 200.
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body() loginDto: LoginDto): Promise<IssuedAccessToken> {
    return this.authService.login(loginDto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  async me(@CurrentUserId() userId: string): Promise<UserResponse> {
    return this.authService.me(userId);
  }
```

`backend/src/auth/auth.module.ts` gains the JwtModule registration from
section 2, plus:

```ts
  providers: [AuthService, PasswordService, AccessTokenService, JwtAuthGuard],
  // Exported because Phase 2 and Phase 3 modules will protect their own routes
  // with the same guard.
  exports: [JwtAuthGuard, AccessTokenService],
```

## 10. Tests

`backend/src/auth/access-token.service.spec.ts` (unit, no database, no Nest
testing module: `JwtService` is constructed directly)

```ts
import { JwtService } from '@nestjs/jwt';
import { AccessTokenService } from './access-token.service.js';

const SECRET = 'test-secret-that-is-at-least-32-characters-long';

function buildService(secret = SECRET): { service: AccessTokenService; jwtService: JwtService } {
  const jwtService = new JwtService({
    secret,
    signOptions: { algorithm: 'HS256', expiresIn: 900 },
    verifyOptions: { algorithms: ['HS256'] },
  });

  const service = new AccessTokenService(jwtService, {
    jwtSecret: secret,
    accessTtlSeconds: 900,
  });

  return { service, jwtService };
}

describe('AccessTokenService', () => {
  it('issues a token whose subject is the user id', async () => {
    const { service } = buildService();

    const issued = await service.issue('user-1');
    const payload = await service.verify(issued.accessToken);

    expect(payload.sub).toBe('user-1');
    expect(issued.expiresIn).toBe(900);
  });

  it('rejects a token signed with a different secret', async () => {
    const { service } = buildService();
    const other = buildService('a-completely-different-secret-32-chars');

    const issued = await other.service.issue('user-1');

    await expect(service.verify(issued.accessToken)).rejects.toThrow();
  });

  it('rejects a tampered payload', async () => {
    const { service } = buildService();
    const issued = await service.issue('user-1');

    const [header, , signature] = issued.accessToken.split('.');
    const forgedPayload = Buffer.from(JSON.stringify({ sub: 'someone-else' })).toString(
      'base64url',
    );

    await expect(
      service.verify(`${header}.${forgedPayload}.${signature}`),
    ).rejects.toThrow();
  });

  it('rejects an unsigned token claiming alg: none', async () => {
    const { service } = buildService();

    // The classic forgery. This test is the reason `algorithms` is pinned in
    // verifyOptions; without that pin, this token is accepted.
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: 'attacker' })).toString('base64url');

    await expect(service.verify(`${header}.${payload}.`)).rejects.toThrow();
  });

  it('rejects an expired token', async () => {
    const { service, jwtService } = buildService();

    const expired = await jwtService.signAsync({ sub: 'user-1' }, { expiresIn: -10 });

    await expect(service.verify(expired)).rejects.toThrow();
  });

  it('rejects a validly signed token with no subject', async () => {
    const { service, jwtService } = buildService();

    const noSubject = await jwtService.signAsync({ role: 'ADMIN' });

    await expect(service.verify(noSubject)).rejects.toThrow();
  });
});
```

Added to `backend/src/auth/password.service.spec.ts`:

```ts
  it('returns false, and still does the work, when there is no stored hash', async () => {
    const passwords = new PasswordService();
    await passwords.onModuleInit();

    expect(await passwords.verifyAgainst(undefined, 'anything at all')).toBe(false);
  });

  it('verifies against a real stored hash', async () => {
    const passwords = new PasswordService();
    await passwords.onModuleInit();

    const hashed = await passwords.hash(plain);

    expect(await passwords.verifyAgainst(hashed, plain)).toBe(true);
    expect(await passwords.verifyAgainst(hashed, 'wrong')).toBe(false);
  });
```

`backend/test/auth-login.e2e-spec.ts`

```ts
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createTestApp } from './create-test-app.js';

describe('Login and access tokens (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;

  const credentials = { email: 'someone@example.com', password: 'a-long-enough-password' };

  async function registerAndLogin(): Promise<string> {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send(credentials)
      .expect(201);

    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send(credentials)
      .expect(200);

    return response.body.accessToken;
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE TABLE users CASCADE');
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns an access token and its lifetime', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send(credentials)
      .expect(201);

    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send(credentials)
      .expect(200);

    expect(typeof response.body.accessToken).toBe('string');
    expect(response.body.accessToken.split('.')).toHaveLength(3);
    expect(response.body.expiresIn).toBe(900);
  });

  it('never returns the password hash from login', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send(credentials)
      .expect(201);

    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send(credentials)
      .expect(200);

    expect(JSON.stringify(response.body)).not.toContain('argon2');
  });

  it('answers identically for a wrong password and an unknown account', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send(credentials)
      .expect(201);

    const wrongPassword = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ ...credentials, password: 'a-different-password' })
      .expect(401);

    const unknownAccount = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'nobody@example.com', password: credentials.password })
      .expect(401);

    // Same status, same error, same message. Any difference here is an
    // account-enumeration oracle.
    expect(wrongPassword.body.message).toBe(unknownAccount.body.message);
    expect(wrongPassword.body.error).toBe(unknownAccount.body.error);
  });

  it('rejects an unauthenticated request to a protected route', async () => {
    await request(app.getHttpServer()).get('/api/v1/auth/me').expect(401);
  });

  it('rejects a malformed Authorization header', async () => {
    const token = await registerAndLogin();

    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', token)
      .expect(401);
  });

  it('returns the caller identified by the token', async () => {
    const token = await registerAndLogin();

    const response = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(response.body).toEqual({
      id: expect.any(String),
      email: credentials.email,
    });
  });

  it('rejects a tampered token', async () => {
    const token = await registerAndLogin();

    const [header, payload, signature] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ sub: 'someone-else' })).toString('base64url');

    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${header}.${forged}.${signature}`)
      .expect(401);
  });

  it('rejects an unsigned alg: none token', async () => {
    await registerAndLogin();

    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: 'attacker' })).toString('base64url');

    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${header}.${payload}.`)
      .expect(401);
  });
});
```

## 11. How this gets verified

1. `typecheck`, `typecheck:db`, `lint` clean.
2. `npm test` and `npm run test:e2e` green.
3. Boot with `JWT_SECRET` deleted, and with one 8 characters long, and confirm
   both stop the process at startup with a readable message.
4. Manual `curl`: register, login, call `/auth/me` with the token, then with no
   header, then with the last character of the token changed.
5. Decode the token payload with `base64 -d` to see that it contains only
   `sub`, `iat` and `exp`, and no email.

## 12. Things to watch when applying this

- **`addSelect` and `select: false`.** The login test is what proves the hash
  actually comes back; if the query builder alias and the property name do not
  line up, `passwordHash` is silently `undefined` and every login fails with a
  401 that looks like a wrong password. That failure mode is worth recognising
  because it is quiet.
- **`expiresIn` typing.** `@types/jsonwebtoken` has tightened this over recent
  versions. A plain number of seconds should be accepted; if the typecheck
  disagrees, the fix is a string like `'900s'`, not a cast.
- **`PasswordService` gains `OnModuleInit`.** Its existing unit tests construct
  it directly with `new`, so they must call `onModuleInit()` themselves before
  using `verifyAgainst`. Nest does it automatically in the running app.
- **Both new e2e specs truncate `users`.** `vitest.config.e2e.ts` already sets
  `fileParallelism: false`, so they cannot interfere with each other, but that
  setting is now load-bearing rather than merely tidy.

# Slice 3 — Refresh, rotation, reuse detection

Not started.

# Slice 4 — Logout and hardening

Not started.
