# Phase 2 — Authorization and Resource Ownership

Working document for Phase 2. Same shape as Phase 1: the design first, then the
per-slice record as it is built. `CLAUDE.md` stays the source of truth for
locked decisions; the reasoning lives here.

The spec says "do not automatically invent permissions" and "discuss and define
permissions before implementation". Section 11 records what was decided and why,
rather than assumed.

## Slices

| # | Slice | Ships | Status |
| --- | --- | --- | --- |
| 0 | Design brief | Concepts, decisions, schema, endpoints | **approved** |
| 1 | Roles and the first admin | `ALTER TABLE users`, `Role`, seed script, role on `/auth/me` | done |
| 2 | Organizations and RBAC | `organizations`, `users.organization_id`, `@Roles`, `RolesGuard` | done |
| 3 | Ownership and IDOR/BOLA | Scoped queries, 404-not-403, negative security tests | done |

---

# Slice 0 — Design brief

No code.

## 1. Authentication versus authorization

Phase 1 answered **who are you**. A valid access token proves the caller is a
particular user, and `JwtAuthGuard` refuses anyone who cannot prove it.

Phase 2 answers **may you do this, to this specific thing**. Those are different
questions, and the second is the one that protects data.

Everything built in Phase 1 currently makes exactly one authorization decision:
`GET /auth/me` returns the caller's own record, using the id from the token. It
never accepts an id from the client, so there is nothing to get wrong yet. Every
endpoint from here on has an identifier in the path, and each one needs the
second question answered explicitly.

## 2. RBAC, and the thing it cannot do

Role-based access control asks: **may this kind of user perform this kind of
action?** Three roles are named in the spec: `USER`, `ORGANIZER`, `ADMIN`.

RBAC is genuinely useful. It is declarative, uniform, needs no knowledge of the
resource, and reads clearly at the top of a handler.

What it cannot do is the important part. Consider `PATCH /events/:id` guarded by
`@Roles(ORGANIZER)`. That check says *"organizers may edit events"*. It does not
say *"this organizer may edit **this** event"*. Any organizer, from any
organization, passes it.

**That gap is where the vulnerability lives.** RBAC alone, applied to
object-scoped endpoints, is the single most common cause of broken object
authorization. Roles and ownership are complementary, not alternatives, and of
the two it is ownership that actually keeps one tenant's data away from another.

## 3. Resource ownership

Two distinct shapes appear in this domain.

**Direct ownership.** A user owns their own reservations and payments. The check
is `resource.userId === callerId`, and the caller's id comes from the token, so
no extra lookup is needed.

**Organizational ownership.** An organizer manages events belonging to their
organization. The check is
`event.organizationId === callerOrganizationId`, and the caller's organization
is *not* in the token.

That second one forces a decision.

### Should the role and organization live in the token?

| | In the JWT | Looked up per request |
| --- | --- | --- |
| Cost | No query | One indexed primary key lookup |
| Freshness | Stale until the token expires | Always current |
| Revoking a privilege | Takes effect in up to 15 minutes | Immediate |

**Recommendation: look them up.** Phase 1 already accepted that a *session* can
outlive a logout by up to 15 minutes. Accepting the same staleness for
*authorization* is a materially worse trade: it means a user removed from an
organization, or demoted from ADMIN, keeps those privileges for a further 15
minutes. That is a privilege-escalation window, not merely a session window.

The cost is honest and worth writing down: every authorized request gains a
users-table read. It is a single lookup on a primary key, and caching it is
exactly the kind of concrete problem Redis exists to solve in Phase 5. Adding
the cache before the cost is measurable would be premature.

## 4. IDOR and BOLA

Two names for nearly the same failure.

**IDOR**, insecure direct object reference: the API takes an identifier from the
client and reads or writes that object without checking the caller is allowed
to. `GET /users/<someone-else's-uuid>` returning their record.

**BOLA**, broken object level authorization: the same defect named from the
authorization side. It is number one on the OWASP API Security Top 10, because
it is easy to introduce and invisible in a passing happy-path test suite.

### Unguessable is not unauthorized

Phase 1 chose UUID primary keys, partly so identifiers are not enumerable: an
attacker cannot walk `/users/1`, `/users/2`. That is worth having.

It is not a defence. It raises the cost of *discovering* an id and does nothing
once one is known, and ids leak constantly through shared URLs, logs, screen
shots, referrer headers, and former colleagues. Treating an unguessable
identifier as a security control is the classic version of this mistake.

The fix is always structural: **the authorization check has to sit on the path
between the request and the data, not beside it.**

## 5. Client-provided ownership manipulation

Three vectors, with different answers.

**Body fields.** A client posts `organizationId` or `userId` hoping to attach a
resource to someone else. Two defences already exist from Phase 0: the DTO does
not declare those fields, and `whitelist` plus `forbidNonWhitelisted` rejects
them with a 400. A Phase 1 test already proves this for `role: 'ADMIN'`.

**Role escalation.** Same mechanism, same defence. Verified.

**Path and query identifiers.** These *are* client-provided, legitimately and
unavoidably. `GET /events/:id` has to accept an id. Here the identifier is fine
and the check is what protects the object.

The rule that falls out covers all three: **ownership is never accepted from the
client, only derived from the auth context or verified against it.**

## 6. How Nest expresses this

**Guards** run before the handler, return a boolean or throw, and receive an
`ExecutionContext`.

**`ExecutionContext`** extends `ArgumentsHost`, which Phase 1's exception filter
already used to reach the request. It adds `getHandler()` and `getClass()`, and
those are what make declarative authorization possible: they let a guard find
metadata that a decorator attached to the specific route being called.

**`Reflector`** reads that metadata. `@Roles(Role.ADMIN)` is `SetMetadata` under
the hood; `RolesGuard` uses `reflector.getAllAndOverride` to read the method's
value, falling back to the controller's.

**Custom decorators come in two kinds**, and Phase 1 only used one:
- *Param* decorators extract from the request. `@CurrentUserId()` already exists.
- *Metadata* decorators attach data for a guard to read. `@Roles()` will be the
  first of these.

**Order matters.** Guards run global, then controller, then method. `RolesGuard`
must run after `JwtAuthGuard`, because it needs an identity to check a role
against. Since both would be declared on the same route, the order in
`@UseGuards(JwtAuthGuard, RolesGuard)` is the order they execute.

## 7. Which guards actually earn their place

The spec lists four candidates and says not to create guards without a clear
responsibility. Taking that seriously:

**`JwtAuthGuard`.** Exists. Answers "who". Unchanged.

**`RolesGuard`.** Earns its place. Role checks need nothing but the caller, are
identical everywhere, and read well as a declaration. Build it.

**`PermissionsGuard`.** Does **not** earn its place, yet. A permission layer
(`event:update`, `organization:manage`) sitting between roles and actions pays
off when roles multiply, become configurable per tenant, or are assembled from
overlapping grants. With three fixed roles it is indirection with no payoff: a
mapping table that always has one entry per role. Revisit it if organizations
ever need custom roles.

**Ownership checks: not a guard.** This is the most important call in the phase,
and it runs against the obvious instinct.

An `OwnershipGuard` would have to load the resource to check who owns it. The
handler then loads it again. That is two queries for one object, and worse, a
window between the check and the use in which the row can change. Check-then-act
is the pattern Phase 1 already rejected for duplicate emails, for the same
reason.

The better shape is to make the authorization part of the query the service is
already running:

```
WHERE id = :id AND organization_id = :callerOrganizationId
```

One query, no gap, and it cannot be bypassed by a code path that forgets the
guard, because there is no unscoped query to call. The tradeoff is that this
cannot be declarative, so it must be covered by tests rather than by reading the
decorators above a handler.

## 8. 403 or 404?

A scoped query returns nothing for two different reasons: the resource does not
exist, or it exists and belongs to someone else. Distinguishing them in the
response is an information leak, because a 403 confirms the object exists.

**Recommendation: 404 for objects the caller may not see**, and 403 only where
the caller is legitimately allowed to know the object exists but not to perform
the action. In practice, that means the scoped query returning zero rows becomes
a 404, which is also the simplest possible implementation.

## 9. The `role` column

Phase 1 deferred this deliberately, and Phase 2 gets the payoff: the first
migration that alters a table which already holds rows.

Three ways to model it:

| Approach | Trade |
| --- | --- |
| Postgres native `ENUM` | Type-safe in the database; adding a value needs `ALTER TYPE`, removing one is genuinely painful |
| `text` + `CHECK` constraint | Enforced, readable, and the constraint is easy to alter |
| `text`, validated only in the app | No database guarantee; a bad migration or manual query can write anything |

**Recommendation: `text` with a `CHECK` constraint**, `NOT NULL DEFAULT 'USER'`.
The default is what makes the `ALTER TABLE` work against existing rows without a
backfill step, and it is the correct default anyway. The third option is out:
the database should not be able to hold a role the application cannot interpret.

The TypeScript side is a `Role` string union or enum, and `class-validator`'s
`@IsEnum` guards any endpoint that ever accepts one. Note that `erasableSyntaxOnly`
is on in the frontend tsconfig but not the backend's, so a real `enum` is
available server-side; a union of string literals works too and is lighter.

## 10. What Phase 2 should and should not build

A scoping decision, because it is easy to get this wrong in both directions.

Phase 2 should build the **mechanism**: the role column, `RolesGuard`, the
`@Roles` decorator, the scoped-query ownership pattern, and the 404-not-403
convention. Then it should apply that mechanism to the resources that **exist
today**, which is users, plus organizations if section 11 puts them in scope.

Phase 2 should **not** write authorization rules for events, ticket types or
reservations. Those resources are created in Phase 3. Writing their rules now
would mean inventing business rules for entities that do not exist, which the
hard rules forbid, and the rules would be guesses that Phase 3 then has to
unpick.

## 11. Decisions

Answered on 2026-08-30. Each was a real fork, not a formality.

**Organizations are created in Phase 2, minimally.** The spec lists Organizations
under Phase 3, but Phase 2's own requirement is *"an organizer must not modify
resources belonging to another organization"*, which cannot be built or tested
without them. So Phase 2 creates the `organizations` table and the link from
users, and nothing more. Events, ticket types and organization management
features stay in Phase 3. Without this, the harder and more valuable half of the
phase, cross-tenant protection, would ship untested.

**A user belongs to at most one organization.** `users.organization_id`,
nullable. An `ORGANIZER` belongs to exactly one, a `USER` to none, an `ADMIN` is
global. The ownership check stays a single column comparison. A membership join
table would allow organizing for several organizations and turn every check into
a join or subquery; it is a genuinely different data model, so it was decided
now rather than discovered later.

**An `ADMIN` creates organizations and assigns organizers.** Promotion to
`ORGANIZER` happens in the same operation that attaches the user to the
organization. The alternative, self-service where the creator is promoted
automatically, means a user escalates their own role, which needs a much more
careful rule. This choice also gives `ADMIN` a real job in this phase instead of
being a role nothing exercises.

**The first admin comes from a seed script.** `npm run seed:admin`, reading
credentials from the environment, safe to re-run. Committed and reviewable, and
identical on this machine and on the VPS in Phase 12. Bootstrapping on first boot
would leave a privileged write path in the startup sequence permanently, for a
one-time need, and it fires on an accidentally empty database.

## 12. Schema

Two migrations. Both are more interesting than Phase 1's, because `users`
already holds rows.

### Migration 3: add `role` to `users`

| Change | Detail |
| --- | --- |
| `role` | `text NOT NULL DEFAULT 'USER'` |
| `users_role_check` | `CHECK (role IN ('USER', 'ORGANIZER', 'ADMIN'))` |

The default is what makes this work against existing rows with no backfill step,
and it is the correct default anyway. The `CHECK` means the database cannot hold
a role the application is unable to interpret.

### Migration 4: `organizations`, and the link

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `uuid` | primary key, `gen_random_uuid()` |
| `name` | `text` | not null, unique |
| `created_at` / `updated_at` | `timestamptz` | not null, default `now()` |

Then on `users`:

- `organization_id uuid NULL REFERENCES organizations(id) ON DELETE RESTRICT`
- `CHECK (role <> 'ORGANIZER' OR organization_id IS NOT NULL)`

Two things worth pausing on.

**`ON DELETE RESTRICT`, not `SET NULL`.** `SET NULL` would leave an `ORGANIZER`
with no organization, which is exactly the invalid state the `CHECK` above
forbids, so the two would contradict each other. `RESTRICT` refuses to delete an
organization that still has members. Nothing deletes organizations in Phase 2
anyway; this is about which invariant the schema commits to.

**The `CHECK` encodes a business rule in the database.** "An organizer always
belongs to an organization" is now impossible to violate, including through a
bad migration or a manual query. It also forces the promotion operation to set
`role` and `organization_id` in one statement, which is the correct behaviour
regardless.

`name` is unique so the constraint gets exercised and duplicates are obvious.
Real organizations can legitimately share a name; if that ever matters, the
constraint comes off.

## 13. Endpoint contracts

| Method | Path | Who | Result |
| --- | --- | --- | --- |
| `GET` | `/auth/me` | any authenticated | now also returns `role` and `organizationId` |
| `POST` | `/organizations` | `ADMIN` | `201` with `{ id, name }`; `409` on a duplicate name |
| `GET` | `/organizations/:id` | `ADMIN`, or a member | `200`, or `404` |
| `PATCH` | `/organizations/:id` | `ADMIN`, or the `ORGANIZER` of that org | `200`, or `404` |
| `POST` | `/organizations/:id/organizers` | `ADMIN` | `204`. Attaches the user and promotes them |

`404` rather than `403` on the two `:id` routes, per section 8: a `403` would
confirm the organization exists.

`POST /organizations/:id/organizers` takes `{ userId }` in the body. That is a
client-provided user id, which is fine here precisely because the route is
`ADMIN`-only; the authorization is on the role, not on the target.

## 14. The seed script

`npm run seed:admin`, backed by a script that boots a standalone Nest context
(`NestFactory.createApplicationContext`) and reuses `UsersService` and
`PasswordService`.

Reusing the real services matters: a standalone Knex seed would have to
re-implement argon2 hashing, and the moment those parameters drift, the seeded
admin's password is hashed differently from everyone else's.

It reads `ADMIN_EMAIL` and `ADMIN_PASSWORD` from the environment and upserts, so
re-running is safe. Those two variables are **not** added to
`EnvironmentVariables`: the API does not need them, and requiring them would
make the app refuse to boot without credentials it never uses. The script
validates its own inputs and exits with a readable message.

It runs against the compiled output, so `npm run build` comes first. Worth
stating in the README rather than discovering.

## 15. Slice plan

**Slice 1, roles and the first admin.** Migration 3, the `Role` type, the entity
column, the seed script, and `role` surfaced on `GET /auth/me`. Runnable end
state: seed an admin, log in, see `"role": "ADMIN"` come back. No guard yet,
because nothing needs protecting until slice 2.

**Slice 2, organizations and RBAC.** Migration 4, the `Organization` entity,
`@Roles` and `RolesGuard`, and the three `ADMIN` endpoints. Runnable end state:
an admin creates an organization and promotes a user; a non-admin gets `403` on
both. This is where `RolesGuard` earns its place on a real route rather than a
contrived one.

**Slice 3, ownership and IDOR/BOLA.** `GET` and `PATCH /organizations/:id`
scoped by the caller's organization, the `404`-not-`403` convention, and the
negative security tests the spec asks for: an organizer of organization A
receiving `404` for organization B, a plain `USER` blocked entirely, and a
client-supplied `organizationId` in a body being rejected by the validation
pipe. This is the slice the phase exists for.

## 16. Reading before implementation

- OWASP API Security Top 10, specifically API1 (BOLA) and API5 (broken function
  level authorization, which is the RBAC half).
- Nest's guards, `ExecutionContext` and `Reflector` documentation. The metadata
  mechanism is the genuinely Nest-specific part; the rest is general
  authorization theory.


---

# Slice 1 — Roles and the first admin

**Done and verified, 2026-09-05.** The code is not reproduced here; this is the
reasoning and the record.

| File | Purpose |
| --- | --- |
| `db/migrations/20260905162509_alter_users_add_role.cjs` | `role` column plus `users_role_check` |
| `src/users/role.ts` | The `Role` enum |
| `src/users/user.entity.ts` | The column |
| `src/users/users.service.ts` | `create` takes a role; `findByEmail`, `setRole` |
| `src/auth/dto/user.response.ts` | `role` on every user response |
| `src/auth/password-policy.ts` | `MIN_PASSWORD_LENGTH`, `MAX_PASSWORD_LENGTH` |
| `src/scripts/seed-admin.ts` | `npm run seed:admin` |
| `src/auth/dto/user.response.spec.ts` | 1 unit test |
| `test/auth-login.e2e-spec.ts` | 2 new e2e tests |

No guard yet: nothing needs protecting until slice 2 has an `ADMIN`-only route.

## Why it is built this way

**The first migration against a populated table.** `NOT NULL DEFAULT 'USER'` is
what makes it work in one statement; without the default, adding a `NOT NULL`
column to a table with rows fails outright and needs an
add-then-backfill-then-constrain sequence. Verified by rolling back and
reapplying with two users present: both came back with `role = 'USER'`.

**The `CHECK` constraint is the real guarantee.** Application validation
protects the API and nothing else. A test writes `role = 'WIZARD'` straight
through `dataSource.query`, bypassing every DTO, and expects Postgres to refuse.

**`role` is not in the token.** The most valuable test in this slice mints a
token while the user is still a `USER`, promotes them to `ADMIN` afterwards, and
asserts `/auth/me` reports `ADMIN` immediately. That is section 3's staleness
decision proven rather than asserted. Confirmed live too: a decoded access token
carries only `sub`, `iat` and `exp`.

**One response shape for a user.** Adding `role` to `UserResponse` changed the
register response as well, which broke two Phase 1 tests that used `toEqual`.
Both were updated rather than loosened to `toMatchObject`: catching a response
shape change is exactly what those assertions are for.

**The seed script reuses `PasswordService`.** A standalone Knex seed would have
to re-implement argon2 hashing, and the moment those parameters drifted the
admin's password would be hashed differently from every other user's.

## Two things found while applying this

**The configured `ADMIN_PASSWORD` was 9 characters**, while `RegisterDto`
requires 12. The seed path goes through `UsersService` directly, so it would
have happily created an admin whose password the API itself would have refused,
making the most privileged account the only one exempt from the password policy.

Fixed in two parts: `MIN_PASSWORD_LENGTH` and `MAX_PASSWORD_LENGTH` moved into
`src/auth/password-policy.ts` and are now used by both `RegisterDto` and the
script, so the policy has one definition; and the script fails with a readable
message and exit code 1 if the password is too short. The local `.env` value was
lengthened.

**Rolling back this migration loses role data.** After `db:down` then `db:up`,
the seeded admin came back as `USER`, because `down` drops the column and `up`
recreates it with the default. That is correct and unavoidable for a dropped
column, but it means a rollback of this migration is **destructive**, unlike
Phase 1's, where `down` only dropped tables that `up` had created. Re-run
`npm run seed:admin` after any rollback past this point.

## What verified it

- `\d users`: `role text NOT NULL DEFAULT 'USER'::text`, and
  `users_role_check CHECK (role = ANY (ARRAY['USER','ORGANIZER','ADMIN']))`.
- `db:down` then `db:up` with rows present; both users retained a valid role.
- `typecheck`, `typecheck:db`, `lint`, `build` clean.
- **33 unit tests** and **34 end-to-end tests** passing.
- `npm run seed:admin` run twice: `Created ADMIN admin@example.com`, then
  `Promoted admin@example.com to ADMIN`. Idempotent.
- `ADMIN_PASSWORD=short npm run seed:admin` exited 1 with
  `ADMIN_PASSWORD must be at least 12 characters.`
- Live: logged in as the seeded admin, `/auth/me` returned `"role": "ADMIN"`, the
  decoded token carried no role claim, and a fresh registration returned
  `"role": "USER"`.

## Carried into slice 2

- `Role` is a real runtime enum, which `RolesGuard` and `@IsEnum(Role)` need.
- `UsersService.setRole` exists, but slice 2 needs role and `organization_id` set
  **together**, because migration 4 adds
  `CHECK (role <> 'ORGANIZER' OR organization_id IS NOT NULL)`. A bare
  `setRole(id, ORGANIZER)` will violate it, which is the constraint doing its job.


---

# Slice 2 — Organizations and RBAC

**Done and verified, 2026-09-05.** The code is not reproduced here; this is the
reasoning and the record.

| File | Purpose |
| --- | --- |
| `db/migrations/20260905185508_create_organizations.cjs` | `organizations`, the link, and the invariant |
| `src/organization/organization.entity.ts` | The entity |
| `src/organization/organization.service.ts` | `create`, `assignOrganizer` |
| `src/organization/organization.controller.ts` | Two `ADMIN` routes |
| `src/organization/organization.module.ts` | Wiring |
| `src/organization/dto/*` | Create, assign, response mapper |
| `src/users/user.entity.ts` | `organizationId` and the `@ManyToOne` relation |
| `src/auth/roles.decorator.ts` | `@Roles(...)`, the first metadata decorator |
| `src/auth/roles.guard.ts` | Reads the metadata, loads the user, publishes it |
| `src/auth/current-user.decorator.ts` | `@CurrentUser()`, written for slice 3 |
| `src/auth/roles.guard.spec.ts` | 5 unit tests |
| `test/organizations.e2e-spec.ts` | 12 end-to-end tests |

The route is `/organizations` (plural), matching the contract in section 13,
even though the folder is `organization/`. The URL is a public contract; the
folder name is cosmetic.

## Why it is built this way

**`RolesGuard` does the lookup, not `JwtAuthGuard`.** Section 3 decided
authorization data is read per request. Putting that read in `JwtAuthGuard`
would charge every authenticated endpoint a users-table query, including ones
that only need the caller's id. Here it is charged only where authorization
depends on it, and Phase 1's guard is untouched.

**No metadata means allow.** A route without `@Roles` is not a decision this
guard is entitled to make, which is what makes it safe to attach at controller
level and let each method declare its own requirement.

**The guard publishes what it loaded** onto `request.authenticatedUser`, so
slice 3's ownership check does not load the same row again.

**Guard order is load-bearing.** `@UseGuards(JwtAuthGuard, RolesGuard)` runs
left to right. Reversed, it produces a 500 from the guard clause rather than a
silent bypass, which is the failure mode to prefer.

**`assignOrganizer` throws inside its transaction, and that is correct here.**
Worth contrasting with Phase 1's reuse detection, where it would have been a
bug: there the transaction had to commit a revocation before rejecting. The rule
is not "never throw in a transaction", it is "know whether the work so far must
survive the rejection".

**Refusing to reassign an `ADMIN` (409).** Not in the spec, decided here:
otherwise an admin passed to that endpoint is silently demoted, and if they were
the only admin nobody can promote them back.

## Corrections made while applying

The owner wrote the entity, service, DTOs, guard, decorators and controller by
hand. The application step found six problems, three of which stopped the
application booting at all.

1. **`OrganizationModule` had no `imports`.** `@InjectRepository(Organization)`
   could not resolve: *"Nest can't resolve dependencies of the
   OrganizationService (?, DataSource)"*.
2. **The guards could not resolve either.** `@UseGuards` constructs guards in
   the **controller's own module injector**, so `AccessTokenService` and
   `UsersService` were not reachable from `OrganizationModule`. Fixed by having
   `AuthModule` provide and export `RolesGuard` (it did neither) and re-export
   `UsersModule`, and by importing `AuthModule`.
3. **`OrganizationResponse` had no `id`.** Not a crash, a dead end: an admin
   created an organization, received `{ name }`, and had no id with which to
   promote anyone. The feature was unusable.
4. **`POST /:id/organizers` did not exist.** `assignOrganizer` was written and
   correct but unreachable.
5. **`organizationId` was typed `string`** on an entity whose column is
   nullable. It compiles, because `string` is assignable to `string | null`, so
   the lie propagates silently until something dereferences it.
6. **Three stray imports**: `Observable` and `NotFoundError` from rxjs, and an
   unused `Role`. `NotFoundError` is one keystroke from `NotFoundException` and
   is the same editor auto-import trap that produced Phase 1's
   `import { error } from 'console'` bug. Notably this still happens with
   Copilot disabled: it is the editor's own auto-import, not a suggestion.

The business logic itself was right: the ordering of checks in
`assignOrganizer`, the combined update, the admin refusal, and all four branches
of `RolesGuard`.

## What verified it

- `\d organizations` and `\d users`: the unique name constraint, the foreign
  key with `ON DELETE RESTRICT`, `users_organization_id_index`, and
  `users_organizer_has_organization CHECK (role <> 'ORGANIZER' OR
  organization_id IS NOT NULL)`.
- The application boots, and both routes are mapped:
  `/api/v1/organizations POST` and `/api/v1/organizations/:id/organizers POST`.
- **39 unit tests** and **46 end-to-end tests** passing.
- The promotion test reuses the member's **pre-promotion token** and still sees
  `ORGANIZER`, which is the per-request lookup working end to end.
- A test writes `role = 'ORGANIZER'` with a null organization straight through
  `dataSource.query` and the database refuses it, proving the invariant rather
  than the code path.

## Carried into slice 3

- `@CurrentUser()` exists and is **used nowhere yet**. Slice 3 is its first
  consumer.
- `RolesGuard` already attaches `organizationId`, so the ownership check needs
  no extra query.
- RBAC is in place, which is exactly the half that does **not** prevent BOLA. An
  organizer of one organization can currently reach any organization's data the
  moment a `:id` route exists. Slice 3 is what closes that.



---

# Slice 3 — Ownership and IDOR/BOLA

**Done and verified, 2026-09-06.** The code is not reproduced here; this is the
reasoning and the record.

| File | Purpose |
| --- | --- |
| `src/organization/organization.service.ts` | `findForCaller`, `renameForCaller`, `canReach` |
| `src/organization/organization.controller.ts` | `GET` and `PATCH /organizations/:id` |
| `src/organization/dto/update-organization.dto.ts` | Declares only `name` |
| `test/organization-ownership.e2e-spec.ts` | 13 end-to-end tests |

Signatures as written by the owner and kept: `findForCaller(id, caller)` and
`renameForCaller(id, caller, name)`.

## The rule: two statuses, two different questions

| Status | Question | OWASP |
| --- | --- | --- |
| `403` | Are you the right **kind** of user for this operation? | API5 |
| `404` | Is this **specific object** yours? | API1, BOLA |

`403` reveals nothing: that the route exists and needs a role is not a secret,
and `RolesGuard` decides it before any data is touched. `404` is deliberately
ambiguous, because "exists but is not yours" would confirm the object exists.

Both `404` paths share one constant, `ORGANIZATION_NOT_FOUND`. A test asserts
the two responses match on status, error and message.

## Why ownership is still not a guard

An `OwnershipGuard` would load the organization to see who owns it and the
handler would load it again: two queries, plus a window between the check and
the use. That is check-then-act, the shape Phase 1 rejected for duplicate
emails. Here the authorization is part of the operation, and there is no
unscoped `findById` on the service for a future route to call by accident.

**Honest caveat about this resource.** The usual shape is a scoped `WHERE`
(`WHERE id = :id AND organization_id = :callerOrgId`), which works when
ownership lives in a different column. For `organizations` the organization
**is** the tenant, so tenant id and row id are the same column and the scope
degenerates into comparing two values already in memory. `canReach` is the
honest version. Phase 3 is where the scoped `WHERE` becomes the real shape,
because an `Event` carries an `organization_id` distinct from its own id.

## Adjustments made while finishing

The owner wrote the service, controller and DTO. Three changes, none to names or
signatures:

1. **`ORGANIZATION_NOT_FOUND` extracted to a constant.** The message was
   repeated as four string literals. If a future edit makes one of them more
   helpful, the `404` leaks exactly what it exists to hide.
2. **The `affected === 0` check moved out of `try`.** It worked as written,
   because the `NotFoundException` passed through the `catch` untouched, but
   only the `update` can raise a unique violation, so only it belongs in the
   `try`. Now the control flow reads straight through.
3. **A missing return type** on the controller's `renameForCaller`.

## What verified it

- `typecheck`, `typecheck:db`, `lint`, `build` clean.
- **39 unit tests** and **59 end-to-end tests** passing.
- Live, as an `ORGANIZER` of Alpha: `GET Alpha 200`, `GET Beta 404`,
  `PATCH Beta 404`, and a body carrying `organizationId` rejected with `400`.
- Both `404` bodies returned the identical message, `Organization not found`.
- The same `GET Beta` as an `ADMIN` returned `200`, proving the `404` was about
  the caller rather than the object.
- `SELECT name FROM organizations` after every rejected write showed `Alpha` and
  `Beta` unchanged. The test suite asserts the row, not just the response,
  because a response assertion alone would pass even if the write had been
  authorised and failed later for another reason.

## Note on the live check

The first attempt at the manual demo showed `403` everywhere and looked like a
bug. It was the demo script: `UID` is a read-only variable in bash, so the
promotion never happened and the user stayed a plain `USER`. Worth recording
because the symptom looked like an authorization fault in the application, and
the tests had already passed.

# Phase 2 complete

All three slices done. What exists now: `users.role` with a `CHECK`, a seeded
first admin, organizations with a one-per-user membership, `@Roles` and
`RolesGuard`, and ownership scoping with the `403`-versus-`404` rule.

The spec's Phase 2 requirements, and where each is satisfied:

| Requirement | Where |
| --- | --- |
| A user must not access another user's protected resources | `403` from `RolesGuard`, tested |
| An organizer must not modify another organization's resources | `canReach` plus `404`, tested |
| IDOR | uuid keys, plus the scope check; "unguessable is not unauthorized" |
| BOLA | `findForCaller` / `renameForCaller`, with the cross-tenant tests |
| Client-provided ownership manipulation | `whitelist` + `forbidNonWhitelisted`, tested for `id` and `organizationId` |

Deliberately not built: `PermissionsGuard`, which with three fixed roles would be
a mapping table with one entry per role. Revisit if organizations ever need
custom roles.

## What Phase 3 inherits

- The scoped-`WHERE` pattern in its natural form, once `Event` carries an
  `organization_id` distinct from its own primary key.
- The `403`-versus-`404` rule, for every `:id` route from here on.
- `@CurrentUser()`, now proven on real routes.
- A reminder from slice 1: rolling back past migration 3 is destructive, so
  `npm run seed:admin` has to be re-run afterwards.
