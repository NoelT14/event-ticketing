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
| 2 | Organizations and RBAC | `organizations`, `users.organization_id`, `@Roles`, `RolesGuard` | **drafted, awaiting review** |
| 3 | Ownership and IDOR/BOLA | Scoped queries, 404-not-403, negative security tests | not started |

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

**Drafted, awaiting review.** Nothing below is in the project yet.

## What ships

- Migration 4: `organizations`, `users.organization_id`, and the constraint that
  an `ORGANIZER` always has one.
- The `Organization` entity, and the first relation on `User`.
- `@Roles(...)` and `RolesGuard`: the metadata decorator and the guard that
  reads it.
- `@CurrentUser()`, giving handlers the caller's role and organization.
- `POST /organizations` and `POST /organizations/:id/organizers`, both `ADMIN`.
- `organizationId` on every user response.

**Correction to the slice plan in section 15.** It said "the three `ADMIN`
endpoints". There are only two that are purely role-gated. `GET` and
`PATCH /organizations/:id` are allowed for a member as well as an `ADMIN`, so
they need ownership scoping and belong in slice 3 with the rest of it.

Runnable end state: an admin creates an organization and promotes a user to
organize it; a plain `USER` gets `403` from both endpoints.

## Suggested order

1. Migration 4
2. `src/organizations/organization.entity.ts`, then the link on `User`
3. `organizationId` on `UserResponse`, and the three tests it breaks
4. `src/auth/roles.decorator.ts`, `src/auth/roles.guard.ts`, `@CurrentUser()`
5. `src/organizations/*` service, DTOs, controller, module
6. `AppModule` imports `OrganizationsModule`

## 1. Migration 4

`npm run db:make create_organizations`

```js
// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.createTable('organizations', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));

    table.text('name').notNullable();
    table.unique(['name'], { indexName: 'organizations_name_unique' });

    table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.alterTable('users', (table) => {
    table
      .uuid('organization_id')
      .nullable()
      .references('id')
      .inTable('organizations')
      .onDelete('RESTRICT');

    table.index(['organization_id'], 'users_organization_id_index');
  });

  // Raw SQL: the business rule reads better written out, and the constraint
  // needs a name we choose so the service can recognise it.
  await knex.raw(`
    ALTER TABLE users
      ADD CONSTRAINT users_organizer_has_organization
      CHECK (role <> 'ORGANIZER' OR organization_id IS NOT NULL)
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw(
    'ALTER TABLE users DROP CONSTRAINT users_organizer_has_organization',
  );

  await knex.schema.alterTable('users', (table) => {
    table.dropIndex(['organization_id'], 'users_organization_id_index');
    table.dropColumn('organization_id');
  });

  await knex.schema.dropTable('organizations');
};
```

**The `CHECK` encodes a business rule the application cannot bypass.** "An
organizer always belongs to an organization" is now impossible to violate,
including through a manual `UPDATE` or a future script. It also forces the
promotion operation to set both columns in one statement, which is the correct
behaviour regardless, so the constraint is shaping the code for the better
rather than merely guarding it.

**`ON DELETE RESTRICT`, not `SET NULL`.** `SET NULL` would leave an `ORGANIZER`
with no organization, which is exactly the state the `CHECK` forbids, so the two
would contradict each other and organization deletion would fail confusingly.
`RESTRICT` refuses to delete an organization that still has members, which is
the honest answer. Nothing deletes organizations in this phase; this is about
which invariant the schema commits to.

**`down` order matters.** The constraint references the column, and the column
references the table, so they come apart in reverse. Dropping the table first
would fail on the foreign key.

## 2. The Organization entity

`backend/src/organizations/organization.entity.ts`

```ts
import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('organizations')
export class Organization {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'text', unique: true })
  name: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
```

## 3. The link on `User`

Added to `backend/src/users/user.entity.ts`:

```ts
  @Column({ type: 'uuid', name: 'organization_id', nullable: true })
  organizationId: string | null;

  @ManyToOne(() => Organization, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization | null;
```

Both the scalar and the relation, mapped to the same column, which is the same
pattern `RefreshToken` already uses for `userId`. The scalar is what every
authorization check actually reads; the relation exists because it is the
correct model and because Phase 3 will want to load an organization with its
members.

**Nothing loads the relation by default.** It is not eager, so the ownership
comparison stays a single column against a single column, with no join.

## 4. `organizationId` on the user response

`backend/src/auth/dto/user.response.ts`:

```ts
export interface UserResponse {
  id: string;
  email: string;
  role: Role;
  organizationId: string | null;
}
```

**This breaks three tests again**, for the same good reason as slice 1: they use
whole-object equality.

- `src/auth/dto/user.response.spec.ts`, whose `satisfies User` fixture now needs
  `organizationId` and `organization`
- `test/auth-register.e2e-spec.ts`, needs `organizationId: null`
- `test/auth-login.e2e-spec.ts`, same

That is the third time `toEqual` has caught a response shape change. It keeps
earning its place.

## 5. The `@Roles` decorator

`backend/src/auth/roles.decorator.ts`

```ts
import { SetMetadata } from '@nestjs/common';
import type { Role } from '../users/role.js';

export const ROLES_METADATA_KEY = 'roles';

export const Roles = (...roles: Role[]) =>
  SetMetadata(ROLES_METADATA_KEY, roles);
```

This is the first *metadata* decorator in the project. `@CurrentUserId()` is a
param decorator, which extracts something from the request;
`@Roles()` attaches data to the route for a guard to read later. The mechanism
that makes that possible is `ExecutionContext.getHandler()`.

## 6. `RolesGuard`

`backend/src/auth/roles.guard.ts`

```ts
import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Role } from '../users/role.js';
import { UsersService } from '../users/users.service.js';
import type { AuthenticatedRequest } from './authenticated-request.js';
import { ROLES_METADATA_KEY } from './roles.decorator.js';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly usersService: UsersService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<Role[] | undefined>(
      ROLES_METADATA_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (required === undefined || required.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const userId = request.authenticatedUserId;

    // Only reachable if JwtAuthGuard did not run first.
    if (userId === undefined) {
      throw new InternalServerErrorException('RolesGuard requires JwtAuthGuard');
    }

    const user = await this.usersService.findById(userId);

    if (user === null) {
      throw new UnauthorizedException('Account no longer exists');
    }

    if (!required.includes(user.role)) {
      throw new ForbiddenException('Insufficient role');
    }

    request.authenticatedUser = {
      id: user.id,
      role: user.role,
      organizationId: user.organizationId,
    };

    return true;
  }
}
```

And `authenticated-request.ts` gains:

```ts
export interface AuthenticatedUser {
  id: string;
  role: Role;
  organizationId: string | null;
}

export interface AuthenticatedRequest extends Request {
  authenticatedUserId?: string;
  authenticatedUser?: AuthenticatedUser;
}
```

Three decisions here worth stating.

**The guard reads no metadata, it allows.** A route with no `@Roles` is not an
authorization decision this guard is entitled to make, so it returns `true` and
gets out of the way. That is what makes it safe to apply at controller level.

**The lookup lives here, not in `JwtAuthGuard`.** Section 3 decided authorization
data is read per request rather than carried in the token, and this is where
that read happens. Putting it in `JwtAuthGuard` instead would charge every
authenticated endpoint a users-table query, including ones that only need the
caller's id. Putting it here charges exactly the endpoints whose authorization
depends on it, and `JwtAuthGuard` stays untouched.

**It attaches what it loaded.** Without that, slice 3's ownership check would
load the same user a second time to find its `organizationId`. The guard has
already paid for the query, so it publishes the result.

**Order is load-bearing.** `@UseGuards(JwtAuthGuard, RolesGuard)` executes left
to right, and `RolesGuard` needs the identity the first one attaches. Getting it
backwards produces a 500 from the guard clause above rather than a silent
bypass, which is the failure mode to prefer.

## 7. `@CurrentUser()`

`backend/src/auth/current-user.decorator.ts`

```ts
import {
  createParamDecorator,
  type ExecutionContext,
  InternalServerErrorException,
} from '@nestjs/common';
import type {
  AuthenticatedRequest,
  AuthenticatedUser,
} from './authenticated-request.js';

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedUser => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.authenticatedUser;

    // Only reachable if the route has no @Roles, so RolesGuard never loaded it.
    if (user === undefined) {
      throw new InternalServerErrorException(
        'Route must declare @Roles for @CurrentUser to be populated',
      );
    }

    return user;
  },
);
```

Same loud-failure pattern as `@CurrentUserId()`: a wiring mistake becomes an
obvious 500 in testing rather than a handler quietly receiving `undefined` and
treating an unauthorized request as somebody.

`@CurrentUserId()` stays for routes that only need the id and skip the role
lookup entirely.

## 8. The organizations service

`backend/src/organizations/organizations.service.ts`

```ts
const NAME_UNIQUE_INDEX = 'organizations_name_unique';

@Injectable()
export class OrganizationsService {
  constructor(
    @InjectRepository(Organization)
    private readonly organizationsRepo: Repository<Organization>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  async create(name: string): Promise<Organization> {
    try {
      return await this.organizationsRepo.save(
        this.organizationsRepo.create({ name }),
      );
    } catch (error) {
      if (isUniqueViolation(error, NAME_UNIQUE_INDEX)) {
        throw new ConflictException('Organization name already taken');
      }

      throw error;
    }
  }

  async assignOrganizer(organizationId: string, userId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const organization = await manager
        .getRepository(Organization)
        .findOne({ where: { id: organizationId } });

      if (organization === null) {
        throw new NotFoundException('Organization not found');
      }

      const users = manager.getRepository(User);
      const target = await users.findOne({ where: { id: userId } });

      if (target === null) {
        throw new NotFoundException('User not found');
      }

      if (target.role === Role.Admin) {
        throw new ConflictException('Cannot reassign an administrator');
      }

      // Both columns together: the CHECK constraint forbids an ORGANIZER
      // without an organization, so setting the role alone would fail.
      await users.update(
        { id: userId },
        { role: Role.Organizer, organizationId },
      );
    });
  }
}
```

**Throwing inside this transaction is correct**, and it is worth contrasting
with Phase 1's reuse detection, where it would have been a bug. There, the
transaction had to *commit* a revocation before rejecting, so the throw had to
happen outside. Here, every failure should leave the database untouched, so
rollback is exactly what we want. The rule is not "never throw in a
transaction", it is "know whether the work so far must survive the rejection".

**One flagged decision: refusing to reassign an `ADMIN`.** The spec does not
cover this case, so rather than pick silently: an admin passed to this endpoint
would otherwise be silently demoted to `ORGANIZER`, and if they were the only
admin, nobody could promote them back. The proposal is `409`. Say if you would
rather it be allowed, or handled by a separate explicit demote endpoint later.

**Reassignment moves a user between organizations**, because a user belongs to
at most one. Calling this twice with different organizations is a move, not an
error, which follows from the cardinality decision.

## 9. Controller and DTOs

`backend/src/organizations/dto/create-organization.dto.ts`

```ts
export class CreateOrganizationDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name: string;
}
```

`backend/src/organizations/dto/assign-organizer.dto.ts`

```ts
export class AssignOrganizerDto {
  @IsUUID()
  userId: string;
}
```

`backend/src/organizations/organizations.controller.ts`

```ts
@Controller('organizations')
@UseGuards(JwtAuthGuard, RolesGuard)
export class OrganizationsController {
  constructor(private readonly organizationsService: OrganizationsService) {}

  @Post()
  @Roles(Role.Admin)
  async create(
    @Body() createOrganizationDto: CreateOrganizationDto,
  ): Promise<OrganizationResponse> {
    const organization = await this.organizationsService.create(
      createOrganizationDto.name,
    );

    return toOrganizationResponse(organization);
  }

  @Post(':id/organizers')
  @Roles(Role.Admin)
  @HttpCode(HttpStatus.NO_CONTENT)
  async assignOrganizer(
    @Param('id', ParseUUIDPipe) organizationId: string,
    @Body() assignOrganizerDto: AssignOrganizerDto,
  ): Promise<void> {
    await this.organizationsService.assignOrganizer(
      organizationId,
      assignOrganizerDto.userId,
    );
  }
}
```

**`ParseUUIDPipe` on the path parameter.** Without it a malformed id reaches
Postgres and comes back as a 500 from a failed uuid cast. With it, the client
gets a 400, which is the honest status for a malformed identifier.

**`@UseGuards` at controller level, `@Roles` per method.** The guards apply to
every route in the controller, including the ones slice 3 adds, and the roles
are declared where they differ. `getAllAndOverride` is what makes a method-level
`@Roles` win over a controller-level one.

**A body `userId` is fine here**, even though "never trust client-provided
ownership" is a hard rule. This route is `ADMIN`-only, and the id names the
*target* of a privileged operation, not the caller's own identity. The rule
prohibits deriving *who you are* from the client, not passing an argument.

`toOrganizationResponse` is an explicit mapper, same as `toUserResponse`, so a
column added later cannot leak by being forgotten.

## 10. Module wiring

`backend/src/organizations/organizations.module.ts`

```ts
@Module({
  imports: [TypeOrmModule.forFeature([Organization]), AuthModule, UsersModule],
  controllers: [OrganizationsController],
  providers: [OrganizationsService],
  exports: [OrganizationsService],
})
export class OrganizationsModule {}
```

`AuthModule` already exports `JwtAuthGuard`; it now also needs to export
`RolesGuard`, and to provide it. `AppModule` imports `OrganizationsModule`.

Dependency direction still holds: `organizations` depends on `auth` and `users`,
neither depends back.

## 11. Tests

**Unit, `src/auth/roles.guard.spec.ts`.** The guard is worth unit testing
because its four branches are pure logic with two injected collaborators, both
trivially faked. Cases:

- no metadata on the route, allows without touching the database
- required role matches, allows and attaches `authenticatedUser`
- required role does not match, throws `ForbiddenException`
- `authenticatedUserId` missing, throws `InternalServerErrorException`
- user no longer exists, throws `UnauthorizedException`

A small `ExecutionContext` fake is enough: `switchToHttp().getRequest()`
returning a plain object, plus `getHandler()` and `getClass()` returning stubs.

**End-to-end, `test/organizations.e2e-spec.ts`.** Truncates `users` and
`organizations`. Needs a seeded admin, so a helper promotes a registered user
with raw SQL rather than depending on the seed script.

- unauthenticated `POST /organizations` returns `401`
- a plain `USER` returns `403`
- an `ADMIN` returns `201` with `{ id, name }`
- a duplicate name returns `409`
- an empty or whitespace-only name returns `400`
- assigning an organizer returns `204`, and the target's `role` and
  `organizationId` are both set
- assigning to an unknown user returns `404`
- assigning within an unknown organization returns `404`
- a malformed organization id returns `400`, not `500`
- a plain `USER` assigning returns `403`
- assigning an `ADMIN` returns `409`
- **the constraint holds against raw SQL**: setting `role = 'ORGANIZER'` with
  `organization_id` left null is rejected by the database

That last one is the counterpart of slice 1's `'WIZARD'` test, and it is the one
that proves the invariant rather than the code path.

## 12. How this gets verified

1. `typecheck`, `typecheck:db`, `lint`, `build` clean.
2. `db:up`, then `\d organizations` and `\d users` showing the foreign key,
   the index, and `users_organizer_has_organization`.
3. `db:down` then `db:up`, proving the reverse order works.
4. Full unit and e2e suites, including the three updated whole-object
   assertions.
5. Live: seed an admin, create an organization, register a second user, promote
   them, and confirm `/auth/me` for that user now reports
   `"role": "ORGANIZER"` with a non-null `organizationId`.
6. Live: repeat the create as the plain user and confirm `403`.

## 13. Things to watch when applying this

- **Three whole-object assertions break first**, by design. Update them rather
  than loosening to `toMatchObject`.
- **`down` must drop constraint, then index, then column, then table.** Any other
  order fails on a dependency.
- **`RolesGuard` needs `Reflector`**, which Nest provides globally; it does not
  need declaring as a provider, but the guard itself does.
- **A rollback past migration 3 still loses roles**, as recorded in slice 1, and
  now also loses organization membership. Re-run `npm run seed:admin` and
  recreate any test organizations.
- **Adding the `organization` relation to `User` means `satisfies User` fixtures
  need both new properties.** The unit test will fail to compile until updated,
  which is the type system doing its job.
