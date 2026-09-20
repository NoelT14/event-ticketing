# Phase 3 — Events and Tickets

Working document for Phase 3. Same shape as before: design first, then the
per-slice record as it is built. `CLAUDE.md` holds locked decisions; the
reasoning lives here.

The spec says *"Define the exact lifecycle and relationships"* and *"Do not
invent ticket states or reservation states without approval"*. Section 10
records what was decided, on 2026-09-06, and why.

## Slices

| # | Slice | Ships | Status |
| --- | --- | --- | --- |
| 0 | Design brief | Domain, lifecycle, schema, decisions | **approved** |
| 1 | Events | `events` with `DRAFT`/`PUBLISHED`, scoped writes, publish | done |
| 2 | Ticket types | `ticket_types`, inventory columns and constraints | done |
| 3 | Public browsing | Anonymous read paths with pagination | done |
| 4 | Credits | `users.credits`, starting balance, `ADMIN` grant | **drafted, awaiting review** |
| 5 | Reservations | Create and cancel. **Deliberately naive**, see section 11 | done |
| 6 | Confirm and payments | Credit deduction, `payments` ledger | done |

---

# Slice 0 — Design brief

No code.

## 1. What this phase is actually for

Phases 1 and 2 built the machinery: who you are, and what you are allowed to
touch. Neither had a domain. Phase 3 is where the product appears.

It is also where **the hard problem of the whole project gets its shape**. The
spec's headline is preventing overselling under concurrent load, and that is
Phase 4. But Phase 4 can only be as good as the model it inherits. If the
inventory is modelled badly here, no amount of locking later fixes it.

So the guiding question for every decision below is: **what does this make
Phase 4 look like?**

## 2. The entities and how they relate

```
Organization  1 ──── N  Event
Event         1 ──── N  TicketType
TicketType    1 ──── N  Reservation
User          1 ──── N  Reservation
Reservation   1 ──── 1  Payment        (proposed)
User          1 ──── 1  credits        (a column, not a table)
```

Reading it in words:

- An **Organization** puts on **Events**. Ownership flows from here, and this is
  the chain that Phase 2's authorization work now has to traverse.
- An **Event** sells one or more **TicketTypes** ("General", "VIP"). The price
  and the inventory live on the ticket type, not on the event, because different
  tiers cost differently and sell out independently.
- A **Reservation** is a user's claim on some quantity of one ticket type.
- A **Payment** is the ledger record of credits moving. Not a provider, per the
  amendment in `CLAUDE.md`.

**The ownership chain is the interesting part.** An organizer may edit their own
organization's events. But an `Event` does not carry a user id; it carries an
`organization_id`. So the check becomes:

```
WHERE events.id = :id AND events.organization_id = :callerOrganizationId
```

This is **the scoped `WHERE` in its natural form**, the one Phase 2's slice 3
could not demonstrate because an organization's tenant id and row id were the
same column. Here they are genuinely different columns, so the pattern finally
earns its keep.

For a `TicketType` the chain is one level longer, which is a real modelling
decision: either join through `events`, or denormalise `organization_id` onto
`ticket_types`. Section 7 covers it.

## 3. The inventory decision

**This is the decision that shapes Phase 4**, and it is question Q1.

### Option A: a counter on the ticket type

```
ticket_types.quantity_total      integer
ticket_types.quantity_available  integer
```

Reserving decrements `quantity_available`. Phase 4 then becomes a study of one
hot row: an atomic conditional decrement
(`UPDATE ... SET available = available - :n WHERE id = :id AND available >= :n`)
compared against `SELECT ... FOR UPDATE`, with
`CHECK (quantity_available >= 0)` as the last line of defence.

- Simple, fast, and one row per tier no matter how large the event.
- Cannot express *which* seat you got. No seat maps, no seat numbers.
- Phase 4's comparison is clean and the failure mode is easy to reason about.

### Option B: one row per seat

```
tickets (id, ticket_type_id, seat_label, status, reservation_id)
```

Reserving claims N rows. Phase 4 becomes a study of
`SELECT ... FOR UPDATE SKIP LOCKED`, which is a genuinely different and also
very real technique.

- Supports assigned seating, and uniqueness is structural: a seat row can only
  be claimed once.
- 20,000 rows for a 20,000 seat event, created up front.
- Overselling becomes impossible by construction, which sounds better but
  actually removes the exact problem Phase 4 exists to solve.

### Recommendation: Option A, the counter

Three reasons.

**The spec's problem is overselling, not seat assignment.** Its Phase 4 example
is literally *"only one ticket remains, many users attempt to reserve it"*. That
is a counter problem. Nothing in the spec asks for seat selection, and adding it
would be inventing a feature.

**It keeps the Phase 4 comparison meaningful.** With per-seat rows, correctness
falls out of the schema and there is much less to compare. With a counter, the
naive implementation is genuinely broken and the fix is a real choice between
two techniques, which is the lesson.

**`CHECK (quantity_available >= 0)` is a teachable backstop.** It means that
even if the application logic is wrong, the database refuses to oversell. That
is a point worth making concrete, and Option B has no equivalent.

Worth saying plainly: Option B is the more realistic model for a real ticketing
product, and `SKIP LOCKED` is a technique worth knowing. If the goal were a
portfolio piece that mirrors production ticketing, it would be defensible. The
counter is chosen because it serves the **learning** goal better here.

## 4. Reservation lifecycle

`CLAUDE.md` proposed this at Phase 0 and it needs confirming (Q2). The spec
forbids inventing states, so this is a proposal.

```
                  ┌──────────────► CONFIRMED   (credits paid, tickets kept)
                  │
   ──► PENDING ───┼──────────────► EXPIRED     (held too long, inventory back)
                  │
                  └──────────────► CANCELLED   (user gave up, inventory back)
```

- **`PENDING`** holds inventory. This is the whole point: the decrement happens
  when the reservation is created, not when it is paid, otherwise two people
  could both reach checkout for the last ticket.
- **`CONFIRMED`** deducts credits and writes the `Payment`. Inventory stays
  gone.
- **`EXPIRED`** and **`CANCELLED`** both return inventory.

Only `PENDING` is a live state. The other three are terminal, and **no
transition out of a terminal state is allowed**. That single rule is what makes
Phase 6's expiration job safe to run twice: it checks the state before acting,
and a reservation already `CONFIRMED` is simply skipped.

**`expires_at` is set at creation**, not computed on read. Two reasons: the
Phase 6 job can find candidates with an indexed query
(`WHERE status = 'PENDING' AND expires_at <= now()`), and the deadline is a fact
about the reservation rather than something that shifts if the TTL config
changes.

## 5. Credits and payments

The amendment in `CLAUDE.md` says payments are internal credits, never a
provider. So:

```
users.credits  integer NOT NULL DEFAULT 0  CHECK (credits >= 0)
```

A column, not a table, because a balance is one number per user. The `CHECK` is
the same idea as the inventory one: the database refuses to let a balance go
negative even if the application miscalculates.

`payments` is the **ledger**: what was charged, to whom, for which reservation.
With `UNIQUE (reservation_id)`, double-charging becomes impossible at the
database level rather than something the code has to remember.

**Two hot rows, and that matters for Phase 4.** Confirming a reservation touches
the user's credit balance and, if it fails, the ticket counter. `CLAUDE.md`
already flags it: *"lock/update ordering must be consistent to avoid
deadlocks"*. Two transactions taking the same two rows in opposite orders
deadlock. That is a Phase 4 problem, but the model must not make it worse, and a
single counter plus a single balance column is the smallest surface it can have.

**How credits are granted is Q4** and genuinely open.

## 6. What the database guarantees

The spec asks for database constraints, and this is where they earn the most.

| Constraint | Prevents |
| --- | --- |
| `CHECK (quantity_available >= 0)` | Overselling, even if the application logic is wrong |
| `CHECK (quantity_available <= quantity_total)` | Returning more inventory than existed |
| `CHECK (credits >= 0)` | A negative balance |
| `CHECK (quantity > 0)` on a reservation | A zero or negative claim |
| `CHECK (ends_at > starts_at)` | An event that ends before it starts |
| `UNIQUE (reservation_id)` on payments | Charging twice for one reservation |
| `UNIQUE (event_id, name)` on ticket types | Two "VIP" tiers on one event |
| Foreign keys with `RESTRICT` | Deleting an event that has reservations against it |

The pattern is the same one Phase 1 and 2 established: **the application
translates the violation into a good error message, and the database is what
actually holds.** A check in application code narrows a race; a constraint
closes it.

## 7. Authorization, and the chain problem

Every write path here is organization-scoped, and Phase 2's rules apply
unchanged: `403` for the wrong kind of account, `404` for an object that is not
yours.

For events the scope is direct:

```
WHERE events.id = :id AND events.organization_id = :callerOrganizationId
```

For ticket types there is a choice, and it is worth naming:

**Join through the event.**

```sql
SELECT tt.* FROM ticket_types tt
  JOIN events e ON e.id = tt.event_id
 WHERE tt.id = :id AND e.organization_id = :callerOrganizationId
```

Correct, normalised, and the ownership lives in exactly one place. Costs a join
on every scoped read.

**Or denormalise `organization_id` onto `ticket_types`.** Faster, no join, but
now the same fact is stored twice and can drift. It would need a trigger or
careful discipline to stay true.

**Recommendation: join through the event.** One source of truth for ownership.
The join is on an indexed primary key and will not be the bottleneck; if it ever
measurably is, that is a Phase 4 or Phase 5 conversation with numbers attached,
not a guess now. Denormalising ownership is exactly the sort of optimisation
that turns into a security bug when the copy goes stale.

## 8. Browsing is public

**Decided: public.** `GET /events` and `GET /events/:id` need no token. This
matches the project statement and what a real ticketing site does, and it went
against the recommendation in the draft, which argued for deferring anonymous
routes until rate limiting exists.

Four consequences follow, and they are the price of the choice:

**Pagination is mandatory from day one.** An unbounded public list endpoint is a
way to pull the whole table. `limit` and `offset` with a hard maximum, validated
in the DTO.

**Only `PUBLISHED` events are visible**, which is what makes the `DRAFT` state
worth having.

**There is no rate limiting until Phase 5.** This is an accepted, recorded risk
rather than an oversight: the first anonymous surface exists before the tool
that protects it. Redis and a limiter arrive in Phase 5, and this endpoint is
the reason they will be needed rather than merely listed.

**The events controller cannot put `@UseGuards` at class level**, unlike
`OrganizationController`. Some of its routes are public and some are not, so
guards go per method. Worth stating because the organizations controller
established the opposite habit, and copying it here would quietly protect the
public routes.

## 9. What Phase 3 must not do

The spec is explicit: *"Avoid prematurely introducing Kafka, Redis, queues,
distributed locks, or microservices."*

So no cache on event listings, no queue for reservations, no distributed lock,
and no background job for expiry. Phase 6 owns expiration; the model only has to
make it possible, which `expires_at` plus an index does.

## 10. Decisions

| # | Question | Decision |
| --- | --- | --- |
| Q1 | Inventory model | **A counter** on the ticket type |
| Q2 | Reservation lifecycle | `PENDING` **holds inventory**; three terminal states, final |
| Q3 | Reservation shape | **One ticket type** plus a quantity |
| Q4 | Credits | **Starting balance** at registration **plus an `ADMIN` grant** |
| Q5 | Event status | **`DRAFT` and `PUBLISHED`** |
| Q6 | Browsing | **Public** |
| Q7 | Reservation write path | **Naive in Phase 3**, fixed in Phase 4 |
| Q8 | Event creation | **`POST /organizations/:id/events`**, one nested route |

Two went against the draft's recommendation and are worth recording as
deliberate.

**Q6, public browsing.** The draft argued that opening a route later is easy
while closing one is a breaking change, so anonymous access should wait for
Phase 5. The counter-argument won: the product statement says users browse
events, and building the authenticated version first would mean rewriting the
frontend and the tests once it opens. The risk is real and named above.

**Q7, a deliberate race.** The draft argued against committing a known bug. The
counter-argument is the stronger one for a learning project: a race that is
described is forgotten, and a race that is *measured failing* is not. Phase 4
becomes an experiment with a before and an after rather than a chapter of
theory. Section 11 sets out exactly which naive form to write, because that
detail matters more than it first appears.

**Q8's shape is worth noting.** `POST /organizations/:id/events` uses the
existing `canReach` unchanged: an `ORGANIZER` may only use their own
organization and gets `404` otherwise, an `ADMIN` may use any. The organization
id lives in the path, never in the body, so there is no exception to the rule
Phase 2 established.

## 11. The deliberate race, precisely

**A correction to something the draft implied.** When offering Q7 it said the
`CHECK` constraint "turns it into 500s". That is only true for one of the two
naive forms, and the difference decides whether the demonstration corrupts data
or merely fails.

### Form 1: read, compute, write an absolute value

```
read  quantity_available            -> 1
check 1 >= 1                        -> ok
write quantity_available = 0
```

Two concurrent requests both read `1`, both check, both write `0`. The result is
`quantity_available = 0` with **two reservations for one ticket**.

`CHECK (quantity_available >= 0)` never fires, because `0 >= 0` is perfectly
valid. This is a genuine lost update, and it **oversells silently**. The
constraint does not save us at all.

### Form 2: relative decrement, no guard

```sql
UPDATE ticket_types
   SET quantity_available = quantity_available - :n
 WHERE id = :id
```

Two concurrent requests both decrement. The second takes the value to `-1`,
`CHECK (quantity_available >= 0)` fires, and that request fails with a `500`
from a constraint violation.

The race is just as real and just as demonstrable, but **the data is never
wrong**. One user gets an ugly error instead of two users owning the same seat.

### Phase 3 writes Form 2

The race is felt, the inventory stays truthful, and the constraint gets to prove
it is a genuine last line of defence rather than decoration.

Phase 4's fix is then a remarkably small diff, which is itself the lesson:

```sql
 WHERE id = :id
+  AND quantity_available >= :n
```

Plus checking the affected row count, exactly as `renameForCaller` already does.

**It must be marked in the code.** A one-line comment naming Phase 4, so that
neither a future reader nor a portfolio reviewer mistakes it for an oversight.
The doc records it, the comment records it, and Phase 4 removes both.

## 12. Schema

Every table gets `id uuid` from `gen_random_uuid()` plus `created_at` and
`updated_at` as `timestamptz`, per the locked conventions.

### `events` (slice 1)

| Column | Type | Notes |
| --- | --- | --- |
| `organization_id` | `uuid` | not null, FK to `organizations`, `RESTRICT` |
| `name` | `text` | not null |
| `description` | `text` | nullable |
| `starts_at` / `ends_at` | `timestamptz` | not null, `CHECK (ends_at > starts_at)` |
| `status` | `text` | not null, default `'DRAFT'`, `CHECK (status IN ('DRAFT','PUBLISHED'))` |

Indexes: `organization_id` for scoped writes, and `(status, starts_at)` for the
public listing, which filters on status and orders by date.

`text` plus `CHECK` for the status, matching `users.role`.

**No `UNIQUE (organization_id, name)`.** The draft proposed it, but annual
events legitimately repeat a name, and nothing depends on uniqueness here.

**Publishing requires at least one ticket type.** This is a proposal, and it
follows directly from why `DRAFT` exists at all: an event with no tiers on sale
is exactly what the state was chosen to prevent. Say if you would rather
publishing be unconditional.

**`DRAFT` to `PUBLISHED` is one way** for now. Unpublishing can be added if a
reason appears; inventing a reverse transition without one would be inventing a
business rule.

### `ticket_types` (slice 2)

| Column | Type | Notes |
| --- | --- | --- |
| `event_id` | `uuid` | not null, FK to `events`, `RESTRICT` |
| `name` | `text` | not null, `UNIQUE (event_id, name)` |
| `price_credits` | `integer` | not null, `CHECK (price_credits >= 0)` |
| `quantity_total` | `integer` | not null, `CHECK (quantity_total > 0)` |
| `quantity_available` | `integer` | not null, `CHECK (quantity_available >= 0 AND quantity_available <= quantity_total)` |

Price in **integer credits, never a float.** Credits are whole units by
construction, which sidesteps floating point money entirely.

That double `CHECK` on `quantity_available` is the most important constraint in
the project. The lower bound stops overselling; the upper bound stops a buggy
cancellation returning more inventory than ever existed.

### `users` gains (slice 4)

| Column | Type | Notes |
| --- | --- | --- |
| `credits` | `integer` | not null, default 0, `CHECK (credits >= 0)` |

New environment variable `STARTING_CREDITS`, applied at registration. The
default stays `0` in the database so the column can be added to existing rows
with no backfill, exactly as `role` was.

**Grants are not ledgered.** A grant simply raises the balance. A full
double-entry ledger, where every credit has a provenance, is a real thing and
deliberately out of scope; `payments` records only what reservations consumed.
Worth naming as a simplification rather than leaving it to be discovered.

### `reservations` (slice 5)

| Column | Type | Notes |
| --- | --- | --- |
| `user_id` | `uuid` | not null, FK to `users`, `RESTRICT` |
| `ticket_type_id` | `uuid` | not null, FK to `ticket_types`, `RESTRICT` |
| `quantity` | `integer` | not null, `CHECK (quantity > 0)` |
| `status` | `text` | not null, default `'PENDING'`, `CHECK (status IN ('PENDING','CONFIRMED','EXPIRED','CANCELLED'))` |
| `expires_at` | `timestamptz` | not null |

Indexes: `(status, expires_at)` for Phase 6's expiration query, and `user_id`
for "my reservations".

`RESTRICT` on both foreign keys, because a reservation is a record of something
that happened. Deleting a user or a ticket type out from under it would destroy
history, and `CASCADE` would do so silently.

### `payments` (slice 6)

| Column | Type | Notes |
| --- | --- | --- |
| `reservation_id` | `uuid` | not null, **`UNIQUE`**, FK `RESTRICT` |
| `user_id` | `uuid` | not null, FK `RESTRICT` |
| `amount_credits` | `integer` | not null, `CHECK (amount_credits > 0)` |

`UNIQUE (reservation_id)` makes charging twice for one reservation impossible at
the database level, rather than something the code has to remember. That
property is what Phase 6 and Phase 7 will lean on for idempotency.

## 13. Endpoints

| Method | Path | Who | Purpose |
| --- | --- | --- | --- |
| `POST` | `/organizations/:id/events` | owning `ORGANIZER`, `ADMIN` | Create as `DRAFT` |
| `PATCH` | `/events/:id` | owning `ORGANIZER`, `ADMIN` | Edit. `404` if not yours |
| `POST` | `/events/:id/publish` | owning `ORGANIZER`, `ADMIN` | `DRAFT` to `PUBLISHED` |
| `POST` | `/events/:id/ticket-types` | owning `ORGANIZER`, `ADMIN` | Add a tier |
| `PATCH` | `/ticket-types/:id` | owning `ORGANIZER`, `ADMIN` | Scoped through the event |
| `GET` | `/events` | **public** | Browse `PUBLISHED` only. Paginated |
| `GET` | `/events/:id` | **public** | One `PUBLISHED` event with its tiers |
| `POST` | `/users/:id/credits` | `ADMIN` | Grant credits |
| `POST` | `/reservations` | authenticated | `{ ticketTypeId, quantity }`. Naive, see section 11 |
| `GET` | `/reservations` | authenticated | The caller's own only |
| `POST` | `/reservations/:id/confirm` | reservation owner | Deducts credits, writes a payment |
| `POST` | `/reservations/:id/cancel` | reservation owner | Returns inventory |

`GET /events/:id` for a `DRAFT` event returns `404` to the public, and to an
organizer of another organization. Its own organizer needs to see it, which
means that route has two behaviours depending on the caller: a genuine wrinkle,
and slice 3 is where it gets resolved.

The reservation routes are scoped by `user_id` from the token, which is the
**direct** ownership shape from Phase 2 section 3, as opposed to the
organizational one used everywhere else in this phase.

## 14. Slice plan

**Slice 1, events.** Migration, entity, `POST /organizations/:id/events`,
`PATCH /events/:id`, `POST /events/:id/publish`, all scoped with `canReach`.
Runnable: an organizer creates a draft in their own organization and gets `404`
for another's.

**Slice 2, ticket types.** Migration with the inventory constraints, the entity,
and the two write routes scoped **through the event**, which is where the join
version of the ownership check appears for the first time.

**Slice 3, public browsing.** `GET /events` paginated and filtered to
`PUBLISHED`, `GET /events/:id` with its tiers. Per-method guards, and the
draft-visibility wrinkle above.

**Slice 4, credits.** `users.credits`, `STARTING_CREDITS` at registration, and
the `ADMIN` grant endpoint.

**Slice 5, reservations.** Create and cancel, with the **Form 2 naive
decrement** and its comment naming Phase 4. Inventory is held from creation and
returned on cancel.

**Slice 6, confirm and payments.** Credit deduction and the `payments` ledger,
in one transaction. This is where the two hot rows meet, and where Phase 4's
deadlock-ordering concern becomes concrete.

## 15. Reading before implementation

- The spec's continuous database track: indexes, composite indexes, constraints,
  `EXPLAIN`, N+1. This phase is where those stop being abstract, especially
  `(status, expires_at)`, `(status, starts_at)`, and the event-with-tiers read.
- Postgres foreign key actions. This phase adds several `RESTRICT`s, and each one
  encodes a real business rule about what may be destroyed.


---

# Slice 1 — Events

**Done and verified, 2026-09-06.** The code is not reproduced here; this is the
business story, the reasoning, and the record.

| File | Purpose |
| --- | --- |
| `db/migrations/20260906180730_create_events.cjs` | The `events` table, its indexes and constraints |
| `src/event/events-status.ts` | `EventStatus` |
| `src/event/event.entity.ts` | The entity and the relation to `Organization` |
| `src/event/dto/event.dto.ts` | `CreateEventDto`, `UpdateEventDto` |
| `src/event/dto/event-response.dto.ts` | `EventResponse` and the mapper |
| `src/event/event.service.ts` | `createForOganizer`, `findforCaller`, `updateForCaller`, `publishForCaller`, `findScopeFor` |
| `src/event/organization-event.controller.ts` | `POST /organizations/:id/events` |
| `src/event/event.controller.ts` | `PATCH /events/:id`, `POST /events/:id/publish` |
| `src/event/event.module.ts` | Wiring |
| `src/database/postgres-error.ts` | Gained `isForeignKeyViolation` |
| `test/events.e2e-spec.ts` | 21 end-to-end tests |

## The story this slice tells

**In business terms.** A venue has an organizer account. That person wants to
put on a concert: they enter a name, a description and the dates, and save it.
Nothing is on sale yet, because the event is a **draft** that only their own
organization can see. That gap is deliberate: an event with no ticket tiers and
no prices should never be findable by a customer. When the organizer is ready
they **publish** it, and only then does the outside world learn it exists.

Meanwhile an organizer from a different venue cannot see, edit or publish that
concert at all. As far as they are concerned, it does not exist.

Everything in this slice serves those two sentences.

## Where business rules became database rules

These are policy, not plumbing:

**`ON DELETE RESTRICT` on the organization.** You cannot delete a venue that
still has events on the books, because that would orphan real commitments to
real customers. `CASCADE` would delete the concerts silently, and that is
exactly the kind of destruction that should require a human decision. There is a
test that tries the delete and expects the database to refuse.

**`CHECK (ends_at > starts_at)`.** An event that ends before it starts is
nonsense. No bug, migration or manual query can now create one.

**`CHECK (status IN ('DRAFT','PUBLISHED'))`.** Only the two states we chose
exist, and the spec's instruction not to invent states is enforced by the schema
rather than by discipline.

**Two indexes for two different readers.** `events_organization_id_index` serves
the organizer asking "show me my venue's events".
`events_status_starts_at_index` serves slice 3's public listing asking
"published events, soonest first". They filter on different columns, so one
index cannot serve both.

## The payoff Phase 2 promised

`findScopeFor` is the scoped `WHERE` in its real form. For an organizer the
query is

```
WHERE id = :id AND organization_id = :callerOrganizationId
```

so another venue's event simply is not in the result set. There is no separate
"then check the owner" step for a future code path to skip, because **the
service has no unscoped read at all**. For an admin the organization clause is
absent, which is Phase 2's cardinality decision showing up inside a query.

## Two decisions worth keeping

**Dates are validated in the service, not the DTO.** `PATCH` may send only one
of the two dates, so the invariant needs the stored value as well as the sent
one, and `class-validator` works field by field. The database `CHECK` is the
absolute backstop; the service check exists so the client gets a `400` with a
clear message rather than a `500`.

**Publishing twice is a `409`, not a silent success.** The second request means
the client believes the event is still a draft, and that belief is wrong.
Saying so is more useful than pretending.

## Two bugs found while applying this

**1. `ManyToOne` was imported from `typeorm/browser`.**

```ts
import { ManyToOne } from 'typeorm/browser';
```

This resolves, exports a working function, compiles and boots without
complaint. But:

```
same getMetadataArgsStorage?  false
```

The browser build has its own metadata store. The `@ManyToOne` decorator was
registering the relation into a store the Node runtime never reads, so
`Event.organization` **did not exist as far as TypeORM was concerned**. No
error, no symptom, until someone tried `relations: ['organization']` and got
nothing back.

Fixed to import from `typeorm`, and confirmed afterwards by inspecting the
metadata directly:

```
relations registered for Event: organization
```

Worth remembering as a class of bug: a wrong *import path* to a dual-build
package can silently split decorator registration, and nothing in typecheck,
lint or boot will notice.

**2. An `ADMIN` creating an event in a non-existent organization got a `500`.**

Found by a test rather than by reading. The logic is sound and the gap is
subtle: `canReach` returns `true` for an admin against **any** organization id,
because an admin reaches everything. For an organizer it never shows, since only
their own organization passes and that one exists. For an admin the insert went
straight to the foreign key and blew up.

Fixed the way this project already handles unique violations: **let the
constraint decide and translate the error**, rather than checking first, which
would be a check-then-act race. `src/database/postgres-error.ts` gained
`isForeignKeyViolation` (SQLSTATE `23503`) alongside `isUniqueViolation`, both
now sharing one helper.

## What was and was not changed

**Not changed, on request:** the method names, including two misspellings,
`createForOganizer` (missing an `r`) and `findforCaller` (lower-case `f`, unlike
`updateForCaller` and `publishForCaller` beside it). The new controller calls
them as they are.

**Changed:** `@Controller('event')` to `@Controller('events')`, matching the
approved contract in section 13 and the plural `organizations`. A public URL is
a contract, so it follows the document rather than the other way round.

**Removed:** an unused `UpdateEvent` import in the service.

**Added:** `TypeOrmModule.forFeature([Event])`, `AuthModule` and
`OrganizationModule` to `EventModule`, without which the application does not
boot. Same root cause as Phase 2 slice 2: `@UseGuards` constructs guards in the
controller's own module injector.

## What verified it

- `\d events`: the foreign key with `RESTRICT`, both indexes, and both `CHECK`
  constraints present under the names chosen.
- `db:down` then `db:up`: batch 5 reverses, constraints coming apart before the
  table.
- `typecheck`, `typecheck:db`, `lint`, `build` clean.
- **39 unit tests** and **80 end-to-end tests** passing.
- Entity metadata inspected directly to confirm the relation is registered.
- Three tests bypass the API entirely and ask the database: an `INSERT` ending
  before it starts, an `UPDATE` to `status = 'CANCELLED'`, and a `DELETE` of an
  organization that still has events. All three refused.
- Every cross-organization test asserts the **row** afterwards, not only the
  response.

## Carried into slice 2

- **The "publishing requires at least one ticket type" rule still is not
  enforced**, because `ticket_types` does not exist yet. It was the main
  justification for having a `DRAFT` state, so until slice 2 adds the check the
  state is only half earning its keep.
- `isForeignKeyViolation` now exists and slice 2 will want it, since a ticket
  type references an event.
- The ownership check for ticket types is one level longer and must **join
  through the event**, per section 7. This slice's `findScopeFor` pattern is the
  starting point.
- `description` cannot be cleared back to `null` through `PATCH`, because `??`
  treats `null` as "no change". A known gap, not a surprise.


---

# Slice 2 — Ticket types

**Drafted, awaiting review.** Nothing below is in the project yet.

Same shape as slice 1: **what it means in business terms** first, then the code,
then the reasoning.

## The story this slice tells

**In business terms.** The organizer has a draft concert. Now they decide what
they are actually selling: a "General" tier at 25 credits with 500 seats, and a
"VIP" tier at 90 credits with 40 seats. Each tier has its own price and its own
stock, because they sell out independently. From this point the venue can see
exactly how many of each remain.

Two rules follow immediately and both are enforced by the database rather than
by hope. **You can never sell more than you have**, and **you can never hand
back more than existed**. Those two sentences are the entire reason this project
exists, and this slice is where they first become real.

Once at least one tier exists, the concert can finally be published. Until then
publishing is refused, which is what the `DRAFT` state was for all along.

## What ships

- Migration 6: `ticket_types` with the inventory columns and their constraints.
- `POST /events/:id/ticket-types` and `PATCH /ticket-types/:id`.
- Ownership scoped **through the event**, which is one level deeper than
  anything so far.
- The publish rule from slice 1 that could not be written yet.

Nothing sells tickets yet. `quantity_available` only ever equals
`quantity_total` until slice 5 starts decrementing it.

## Suggested order

1. Migration 6
2. `ticket-type.entity.ts`, DTOs, response mapper
3. `ticket-type.service.ts`
4. The two controllers, then the module
5. The publish rule in `event.service.ts`

## 1. Migration 6

**In business terms.** This writes down what a ticket tier is: it belongs to one
event, it has a name unique within that event, a price, how many were ever put
on sale, and how many are left. The last two are the numbers the whole system
protects.

```js
// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.createTable('ticket_types', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));

    table
      .uuid('event_id')
      .notNullable()
      .references('id')
      .inTable('events')
      .onDelete('RESTRICT');

    table.text('name').notNullable();
    table.unique(['event_id', 'name'], { indexName: 'ticket_types_event_id_name_unique' });

    table.integer('price_credits').notNullable();
    table.integer('quantity_total').notNullable();
    table.integer('quantity_available').notNullable();

    table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.index(['event_id'], 'ticket_types_event_id_index');
  });

  await knex.raw(`
    ALTER TABLE ticket_types
      ADD CONSTRAINT ticket_types_price_non_negative
      CHECK (price_credits >= 0)
  `);

  await knex.raw(`
    ALTER TABLE ticket_types
      ADD CONSTRAINT ticket_types_total_positive
      CHECK (quantity_total > 0)
  `);

  // The two rules the whole project exists to keep.
  await knex.raw(`
    ALTER TABLE ticket_types
      ADD CONSTRAINT ticket_types_available_within_total
      CHECK (quantity_available >= 0 AND quantity_available <= quantity_total)
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw('ALTER TABLE ticket_types DROP CONSTRAINT ticket_types_available_within_total');
  await knex.raw('ALTER TABLE ticket_types DROP CONSTRAINT ticket_types_total_positive');
  await knex.raw('ALTER TABLE ticket_types DROP CONSTRAINT ticket_types_price_non_negative');

  await knex.schema.dropTable('ticket_types');
};
```

**`CHECK (quantity_available >= 0 AND quantity_available <= quantity_total)` is
the single most important line in the project.** The lower bound is what makes
overselling impossible even when the application is wrong, and Phase 4 is going
to lean on it hard. The upper bound stops a buggy cancellation from returning
more stock than ever existed, which is the mirror-image mistake and much easier
to write by accident.

**`price_credits` is an integer.** Credits are whole units, so money never
touches a float. A ticketing system that accumulates rounding error in its
prices is a ticketing system that cannot balance its books.

**`UNIQUE (event_id, name)`** means one concert cannot have two tiers called
"VIP", while a different concert may of course have its own. Uniqueness is
scoped to the event, not global.

**`ON DELETE RESTRICT` again.** You cannot delete an event that still has tiers
attached, for the same reason you cannot delete a venue with events.

## 2. The entity

```ts
@Entity('ticket_types')
export class TicketType {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', name: 'event_id' })
  eventId: string;

  @ManyToOne(() => Event, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'event_id' })
  event: Event;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'int' })
  priceCredits: number;

  @Column({ type: 'int' })
  quantityTotal: number;

  @Column({ type: 'int' })
  quantityAvailable: number;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
```

**Every decorator from `typeorm`**, never `typeorm/browser`. Slice 1 lost time
to that exact mistake: the browser build has its own metadata store, so the
relation registers somewhere the runtime never reads and silently does not
exist.

The `event` relation is what makes the ownership scoping in section 4 possible.

## 3. DTOs

**In business terms.** What an organizer may send when adding or editing a tier,
and nothing else. They may not set `quantityAvailable` directly: how many are
left is a consequence of sales, not something anyone types in.

```ts
export class CreateTicketTypeDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  priceCredits: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  quantityTotal: number;
}
```

`UpdateTicketTypeDto` is the same three fields, all `@IsOptional()`.

**No `quantityAvailable` and no `eventId` on either.** The available count is
derived, and the event comes from the URL. Anything else in the body is a `400`
from the pipe, with no code here.

The response returns all five: `id`, `eventId`, `name`, `priceCredits`,
`quantityTotal`, `quantityAvailable`. Reading how many are left is exactly what
a buyer and an organizer both want.

## 4. Ownership, one level deeper

**In business terms.** A tier does not know which venue it belongs to. It knows
its concert, and the concert knows the venue. So answering "may this person edit
this tier?" means following that chain.

This is the join the design brief promised in section 7:

```ts
private scopeFor(
  id: string,
  caller: AuthenticatedUser,
): FindOptionsWhere<TicketType> {
  if (caller.role === Role.Admin) {
    return { id };
  }

  if (caller.organizationId === null) {
    throw new NotFoundException(TICKET_TYPE_NOT_FOUND);
  }

  // Nested where on the relation: TypeORM joins events and filters on it.
  return { id, event: { organizationId: caller.organizationId } };
}
```

which produces, in effect:

```sql
SELECT tt.* FROM ticket_types tt
  INNER JOIN events e ON e.id = tt.event_id
 WHERE tt.id = :id AND e.organization_id = :callerOrganizationId
```

**Ownership is stored once, on the event.** The alternative was denormalising
`organization_id` onto `ticket_types` to skip the join, and section 7 rejected
it: a copied ownership fact that goes stale is a security bug, not a performance
win. The join is on an indexed primary key.

**Verify the generated SQL when applying this.** Nested `where` on a relation is
supported, but whether TypeORM emits an inner join or a left join with the
condition in `WHERE` is worth confirming with `DB_LOGGING=true`. Both are correct
here because `event_id` is `NOT NULL`, but it should be checked rather than
assumed, the way the `[rows, rowCount]` surprise in Phase 1 taught us.

For **creating**, there is no tier to scope yet, so the service reuses
`EventService.findforCaller(eventId, caller)`. That call already returns `404`
for another venue's event, so the rule lives in exactly one place.

## 5. Changing capacity, the interesting rule

**In business terms.** A venue opens the balcony and wants 50 more General
tickets. Or a tier oversold on paper and they need to shrink it. Neither may
corrupt the count of what is already gone.

The number that must be preserved is **how many have been sold**:

```
sold = quantityTotal - quantityAvailable
```

So when the total changes:

```
newAvailable = newTotal - sold
```

- 500 total, 80 sold, raise to 600: available goes from 420 to 520. Correct.
- 500 total, 80 sold, cut to 100: available becomes 20. Correct.
- 500 total, 480 sold, cut to 100: available would be **-380**. Rejected with a
  `400`, because you cannot un-sell tickets people already hold.

```ts
const sold = ticketType.quantityTotal - ticketType.quantityAvailable;
const nextTotal = dto.quantityTotal ?? ticketType.quantityTotal;

if (nextTotal < sold) {
  throw new BadRequestException(
    `Cannot reduce capacity below ${String(sold)} already reserved`,
  );
}

ticketType.quantityTotal = nextTotal;
ticketType.quantityAvailable = nextTotal - sold;
```

The `CHECK` constraint remains the backstop; this check exists so the organizer
gets a `400` that explains itself rather than a `500`.

**A note for Phase 4.** This makes the organizer a second writer to
`quantity_available`, alongside the buyer. Two different actors on one hot row
is exactly the situation Phase 4 has to reason about, and it is worth
remembering that this path exists rather than rediscovering it later.

**Price changes are not versioned.** Editing a price changes it for everyone who
has not yet paid. Once reservations exist in slice 5, a `PENDING` reservation
made at the old price would confirm at the new one. Recording it now as a known
simplification; a real system snapshots the price onto the reservation.

## 6. The publish rule, finally

**In business terms.** Publishing means "this is now on sale". An event with no
tiers has nothing to sell, so publishing it would put an empty shop window in
front of customers. Slice 1 could not enforce this because tiers did not exist.

In `event.service.ts`, `publishForCaller` gains one check before flipping the
status:

```ts
const tierCount = await this.ticketTypesRepo.countBy({ eventId: event.id });

if (tierCount === 0) {
  throw new ConflictException('Cannot publish an event with no ticket types');
}
```

`409`, consistent with publishing twice: both mean the event is not in a state
where the request makes sense.

**Where the repository comes from.** `EventModule` adds `TicketType` to its
`forFeature`, so `EventService` can count. The alternative, importing
`TicketTypeModule`, would create a cycle, because `TicketTypeModule` imports
`EventModule` for `findforCaller`. A count query is the smallest thing that
answers a rule which is genuinely *about events* even though the fact it needs
lives elsewhere.

## 7. Controllers and module

```ts
@Controller('events/:eventId/ticket-types')
@UseGuards(JwtAuthGuard, RolesGuard)
export class EventTicketTypeController {
  @Post()
  @Roles(Role.Organizer, Role.Admin)
  async create(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser() caller: AuthenticatedUser,
    @Body() dto: CreateTicketTypeDto,
  ): Promise<TicketTypeResponse> { ... }
}
```

```ts
@Controller('ticket-types')
@UseGuards(JwtAuthGuard, RolesGuard)
export class TicketTypeController {
  @Patch(':id')
  @Roles(Role.Organizer, Role.Admin)
  async update(...): Promise<TicketTypeResponse> { ... }
}
```

Same shape as slice 1: creation is nested under its parent because it happens
*within* an event; editing addresses the tier directly.

```ts
@Module({
  imports: [
    TypeOrmModule.forFeature([TicketType]),
    AuthModule,
    EventModule,
  ],
  controllers: [EventTicketTypeController, TicketTypeController],
  providers: [TicketTypeService],
  exports: [TicketTypeService],
})
export class TicketTypeModule {}
```

`AuthModule` because `@UseGuards` builds the guards in this module's injector.
`EventModule` for `EventService.findforCaller`. `AppModule` imports
`TicketTypeModule`.

## 8. Tests

`backend/test/ticket-types.e2e-spec.ts`, with the same cast as slice 1 plus an
event in each organization.

**Creating**

- unauthenticated `401`, plain customer `403`
- the owning organizer creates a tier, `201`, and `quantityAvailable` equals
  `quantityTotal`
- creating on **another venue's event** returns `404`, and no row is written
- an `ADMIN` creates on either
- a duplicate name within the same event returns `409`
- the **same name on a different event** succeeds, proving the uniqueness is
  scoped
- `priceCredits: -1` and `quantityTotal: 0` both return `400`
- a body carrying `quantityAvailable` or `eventId` returns `400`

**Editing capacity**

- raising the total raises available by the same amount
- lowering the total below what is already sold returns `400`, with the row
  unchanged. Sold is simulated with a direct `UPDATE` to `quantity_available`,
  since nothing sells tickets until slice 5
- editing **another venue's tier** returns `404`, and the row is unchanged

**Publishing**

- publishing an event with no tiers returns `409`
- adding a tier then publishing returns `201` and the event is `PUBLISHED`

**The constraints, not the code**

- a raw `UPDATE` setting `quantity_available = -1` is refused
- a raw `UPDATE` setting `quantity_available` above `quantity_total` is refused
- a raw `DELETE` of an event that still has tiers is refused

## 9. How this gets verified

1. `typecheck`, `typecheck:db`, `lint`, `build` clean.
2. `\d ticket_types`: the foreign key, the composite unique index, and all
   three `CHECK`s.
3. `db:down` then `db:up`.
4. Full unit and e2e suites green.
5. **`DB_LOGGING=true` once**, to read the SQL the nested `where` actually
   generates and confirm the join is what section 4 claims.

## 10. Things to watch when applying this

- **Import every decorator from `typeorm`.** Slice 1's silent broken relation
  came from `typeorm/browser`, and the new entity has the same shape.
- **`EventModule` gains `TicketType` in `forFeature`**, and that is deliberate,
  not a mistake. Importing `TicketTypeModule` instead would be a cycle.
- **`countBy` versus `count`.** `countBy(where)` is the short form; getting it
  wrong returns the count of the whole table, which would make the publish rule
  pass for an event with no tiers of its own. Worth a test that publishes event
  B while only event A has tiers.
- **Capacity edits touch `quantity_available`**, which Phase 4 will treat as a
  hot row with two writers.


---

# Slice 3 — Public browsing

**Drafted, awaiting review.** Nothing below is in the project yet.

## The story this slice tells

**In business terms.** Everything so far has been the back office. A venue logs
in, creates a concert, prices its tiers, publishes it. Nobody outside can see
any of it, so the product does not exist yet as far as a customer is concerned.

This slice opens the shop window. **Anyone, with no account at all**, can browse
what is on sale and open one concert to see its tiers and how many seats remain.
Drafts stay invisible: a customer must never find a half-finished event with no
prices on it. And because the door is now open to the whole internet, the list
can never return "everything" — it hands back a page at a time.

There is one loose end from slice 1 to tie off. An organizer also needs to see
their **own** drafts, and the public route cannot show them. Section 5 resolves
it.

## What ships

- `GET /events` — public, `PUBLISHED` only, paginated.
- `GET /events/:id` — public, `PUBLISHED` only, with its ticket tiers.
- `GET /organizations/:organizationId/events` — the organizer's own list,
  **all statuses**, paginated.
- A reusable pagination DTO and response envelope in `common/`.
- `EventController`'s guards move from the class to the individual methods.

## Suggested order

1. `common/dto/pagination-query.dto.ts` and `common/types/paginated.ts`
2. The three service methods
3. `event-detail-response.dto.ts`
4. `EventController` restructured, `OrganizationEventController` extended
5. Tests, then `EXPLAIN`

## 1. The trap: guards move from the class to the method

**In business terms.** Two of these routes must be open to strangers and two
must not. They live on the same controller.

Every controller so far has been uniform, so `@UseGuards` sat on the class.
`EventController` no longer is:

```ts
@Controller('events')
export class EventController {
  @Get()          // public
  @Get(':id')     // public

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.Organizer, Role.Admin)

  @Post(':id/publish')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.Organizer, Role.Admin)
}
```

Two failure modes, in opposite directions, and both are quiet:

**Leaving `@UseGuards` on the class** protects the public routes. The symptom is
a `401` on a route that was supposed to need no token — annoying, but loud, and
a test catches it immediately.

**Putting `@Roles` on a method with no `RolesGuard` reachable** is the dangerous
one. `@Roles` is only `SetMetadata`; it writes a value and nothing reads it. The
route then accepts *any* authenticated user, including a plain customer, with no
error anywhere. That is why both decorators are repeated together on each
protected method rather than split up.

`OrganizationEventController` keeps its class-level guards, because every route
on it is authenticated.

## 2. Pagination, and why it is not optional here

**In business terms.** A public list with no limit is a download button for the
entire events table. Someone will find it.

`src/common/dto/pagination-query.dto.ts`:

```ts
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

export const MAX_PAGE_SIZE = 50;

export class PaginationQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  @IsOptional()
  limit: number = 20;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @IsOptional()
  offset: number = 0;
}
```

`src/common/types/paginated.ts`:

```ts
export interface Paginated<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export function paginated<T>(
  items: T[],
  total: number,
  query: { limit: number; offset: number },
): Paginated<T> {
  return { items, total, limit: query.limit, offset: query.offset };
}
```

**`@Type(() => Number)` is mandatory, not decoration.** The global pipe runs
with `enableImplicitConversion: false`, so `?limit=10` arrives as the string
`'10'` and `@IsInt()` would reject it. That setting is deliberate — implicit
conversion turns `Boolean('false')` into `true` — so every numeric input in this
project pays the same one-line cost.

**`@Max(50)` is the actual defence.** Without a ceiling, `?limit=999999` is the
unbounded list with extra steps. `@Min(1)` matters too: `limit=0` would
otherwise become `take: 0`, which TypeORM reads as "no limit".

**Defaults live on the class, not in the service.** `whitelist` strips unknown
keys before the value reaches the handler, and a missing key keeps the class
default, so the service always receives two real numbers.

**A side effect worth knowing:** `forbidNonWhitelisted` is global, so
`GET /events?page=2` returns `400` rather than silently ignoring the parameter.
Strict, and consistent with every other endpoint here.

**Offset pagination has a known ceiling.** `OFFSET 10000` makes Postgres produce
and discard ten thousand rows. Keyset pagination (`WHERE starts_at > :last`) is
the fix and it does not degrade, but it cannot jump to an arbitrary page. At
this scale offset is right; the point is to know which one is in use and why,
not to pre-optimise.

## 3. `GET /events`

**In business terms.** "What is on sale, soonest first."

```ts
async listPublished(
  limit: number,
  offset: number,
): Promise<[Event[], number]> {
  return this.eventsRepo.findAndCount({
    where: { status: EventStatus.Published },
    order: { startsAt: 'ASC', id: 'ASC' },
    take: limit,
    skip: offset,
  });
}
```

**The `status` filter is a scoped `WHERE`, not a check after loading.** Same
principle as ownership in slice 1: there is no unscoped public read anywhere in
the service, so no future code path can forget the filter.

**`id` in the `ORDER BY` is not cosmetic.** Two events starting at the same
instant have no defined relative order. Postgres may return them differently
between two queries, so page 1 and page 2 could both contain the same row, or
neither. A tiebreaker on a unique column makes paging deterministic. This is a
real bug that only appears with duplicate sort keys, which is exactly when
nobody is testing for it.

**This is what `events_status_starts_at_index` was built for** in slice 1. The
index is on `(status, starts_at)`, and the query filters on the first column and
orders by the second, so Postgres can walk the index in order instead of sorting.
Section 8 verifies that with `EXPLAIN` rather than assuming it.

**`findAndCount` issues two queries**, the page and a `COUNT(*)`. That is the
price of returning `total` so a client can render "page 3 of 12". Worth stating,
because the count touches every matching row and is often the more expensive
half.

**Past events are not filtered out.** A concert that already happened still
appears. Hiding it would be inventing a business rule; say so if it should.

## 4. `GET /events/:id`, and the N+1 question

**In business terms.** One concert, with what you can buy and how many are left.

```ts
async findPublishedById(id: string): Promise<Event> {
  const event = await this.eventsRepo.findOne({
    where: { id, status: EventStatus.Published },
  });

  if (event === null) {
    throw new NotFoundException(EVENT_NOT_FOUND);
  }

  return event;
}

async listTicketTypes(eventId: string): Promise<TicketType[]> {
  return this.ticketTypesRepo.find({
    where: { eventId },
    order: { priceCredits: 'ASC', name: 'ASC' },
  });
}
```

**A draft returns `404`, not `403`.** Phase 2's rule, unchanged: a `403` would
confirm the event exists, which is a leak on a public route. To a stranger a
draft is indistinguishable from an id that was never used.

**No `@OneToMany` on `Event`, deliberately.** The obvious alternative is a
relation plus `relations: { ticketTypes: true }`. Two reasons against it here:

- `event.entity.ts` would import `ticket-type.entity.ts`, which already imports
  `event.entity.ts`. TypeORM's `() => TicketType` arrow makes that survivable,
  but a circular import between ES modules is a hazard not worth taking for a
  convenience.
- `EventService` **already has** `ticketTypesRepo` injected — slice 2's publish
  rule needs it. The second query is free.

**The N+1 lesson is the real content of this section.** Loading tiers for one
event is two queries, which is fine. Loading tiers for a *list* of twenty events
by calling `listTicketTypes` in a loop would be twenty-one queries, and it would
look perfectly reasonable in the code. So the list endpoint returns no tiers at
all, and that is a decision rather than an omission. If a listing ever needs a
"from 25 credits" badge, the answer is one grouped aggregate query, not a loop.

`src/event/dto/event-detail-response.dto.ts`:

```ts
export interface EventDetailResponse extends EventResponse {
  ticketTypes: TicketTypeResponse[];
}

export function toEventDetailResponse(
  event: Event,
  ticketTypes: TicketType[],
): EventDetailResponse {
  return {
    ...toEventResponse(event),
    ticketTypes: ticketTypes.map(toTicketTypeResponse),
  };
}
```

Reuses both existing mappers, so the tier shape stays defined in one place.

**Tiers come back cheapest first**, with `name` as the tiebreaker for the same
determinism reason as above.

## 5. The draft wrinkle, resolved

**In business terms.** The organizer needs a screen listing their venue's
events, drafts included. The public route cannot serve it, because it filters
drafts out by design.

Section 13 of the brief left this open. Two ways to close it:

**Optional authentication.** One URL, `GET /events/:id`, behind a guard that
attaches the caller when a token is present and shrugs when it is not. The
handler then shows a draft to its owner. This is what large sites do, and it
keeps the URL space small. The cost is a second guard whose entire job is to
**swallow authentication failures**, which is a dangerous object to have lying
around: applied to the wrong route by a future copy-paste, it silently makes
that route public.

**A separate, plainly authenticated route.** `GET /organizations/:id/events`,
guarded exactly like the `POST` beside it, reusing `canReach` unchanged.

**Recommendation: the separate route.** It mirrors
`POST /organizations/:id/events` exactly, it introduces no guard that fails
open, and what an organizer console actually needs is the *list*, not a single
draft by id. Nothing is lost: creating and editing both return the event in the
response already.

```ts
async listForOrganization(
  organizationId: string,
  caller: AuthenticatedUser,
  limit: number,
  offset: number,
): Promise<[Event[], number]> {
  if (!canReach(organizationId, caller)) {
    throw new NotFoundException(ORGANIZATION_NOT_FOUND);
  }

  return this.eventsRepo.findAndCount({
    where: { organizationId },
    order: { startsAt: 'ASC', id: 'ASC' },
    take: limit,
    skip: offset,
  });
}
```

An organizer asking for another venue gets `404`. An admin may ask for any. That
is `canReach` doing the same job it has done since Phase 2, with no new concept
introduced.

**A consequence to accept:** an admin listing a venue that does not exist gets
an empty page, not a `404`. An empty *list* is not the same kind of lie a `200`
on a nonexistent *object* would be, and pre-checking existence would cost a
second query to produce a nicer error. Recorded rather than fixed.

## 6. Controllers

```ts
@Controller('events')
export class EventController {
  @Get()
  async list(
    @Query() query: PaginationQueryDto,
  ): Promise<Paginated<EventResponse>> {
    const [events, total] = await this.eventService.listPublished(
      query.limit,
      query.offset,
    );

    return paginated(events.map(toEventResponse), total, query);
  }

  @Get(':id')
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<EventDetailResponse> {
    const event = await this.eventService.findPublishedById(id);

    return toEventDetailResponse(
      event,
      await this.eventService.listTicketTypes(event.id),
    );
  }

  // @Patch(':id') and @Post(':id/publish') are unchanged, except that each now
  // carries its own @UseGuards(JwtAuthGuard, RolesGuard).
}
```

`OrganizationEventController` gains one method and keeps its class guards:

```ts
@Get()
@Roles(Role.Organizer, Role.Admin)
async list(
  @Param('organizationId', ParseUUIDPipe) organizationId: string,
  @CurrentUser() caller: AuthenticatedUser,
  @Query() query: PaginationQueryDto,
): Promise<Paginated<EventResponse>> {
  const [events, total] = await this.eventService.listForOrganization(
    organizationId,
    caller,
    query.limit,
    query.offset,
  );

  return paginated(events.map(toEventResponse), total, query);
}
```

**`ParseUUIDPipe` on `:id` matters more on a public route.** Without it a
garbage id reaches Postgres and comes back as an invalid-input-syntax error,
which surfaces as a `500` blaming the server for a client's mistake. With it,
`400`.

## 7. Tests

`backend/test/browsing.e2e-spec.ts`. The fixture needs published and draft
events in two organizations, and tiers on at least one.

**`GET /events`**

- works with **no `Authorization` header at all** — the headline of the slice
- returns only `PUBLISHED`; a draft in the same organization is absent
- `total` counts published events, not every row in the table
- `limit` and `offset` page correctly, and the two pages do not overlap
- `?limit=51`, `?limit=0` and `?offset=-1` all return `400`
- `?page=2` returns `400`, proving `forbidNonWhitelisted` reaches query DTOs
- the default page size applies when nothing is sent
- events come back ordered by `startsAt` ascending

**`GET /events/:id`**

- an anonymous caller gets a published event **with its tiers**, cheapest first
- `quantityAvailable` is present, since that is the number a buyer wants
- a **draft** returns `404` to an anonymous caller
- a draft returns `404` **to its own organizer too** on this route: public means
  public for everyone
- an unknown id returns `404`, a malformed id returns `400`

**`GET /organizations/:id/events`**

- unauthenticated `401`, plain customer `403`
- the owning organizer sees their **drafts and published** events
- an organizer asking for another venue gets `404`
- an admin sees any venue's events

**The guards actually moved**

- `PATCH /events/:id` with no token still returns `401`
- `POST /events/:id/publish` as a plain customer still returns `403`

Those last two look redundant against slice 1's suite, and they are exactly the
tests that catch a class-level `@UseGuards` being deleted wholesale instead of
being moved down onto the methods.

## 8. How this gets verified

**Done and verified, 2026-09-07.**

1. `typecheck`, `lint`, `build` clean.
2. **39 unit tests** and **128 end-to-end tests** green, 22 of them the new
   `test/browsing.e2e-spec.ts`.
3. `EXPLAIN (ANALYZE, BUFFERS)` on the listing query, measured against 20,000
   seeded events (13,334 published) inside a rolled-back transaction so the dev
   database kept nothing.

### The plan at the first page

```
Limit  (actual time=0.041..0.048 rows=20)
  Buffers: shared hit=3
  ->  Incremental Sort  (actual time=0.039..0.043 rows=20)
        Sort Key: starts_at, id
        Presorted Key: starts_at
        Full-sort Groups: 1  Sort Method: quicksort  Peak Memory: 27kB
        ->  Index Scan using events_status_starts_at_index on events
              (actual time=0.019..0.025 rows=21)
              Index Cond: (status = 'PUBLISHED'::text)
Execution Time: 0.075 ms
```

The index is used, and the important number is `rows=21`. Thirteen thousand
rows match the filter and Postgres read **twenty-one**, because `LIMIT` stops
the index scan as soon as the page is full. Three buffer hits, no disk.

**A correction to what section 3 predicted.** It said the plan should show *no
`Sort` node*. There is one — an `Incremental Sort` — and the reason is the `id`
tiebreaker. The index orders by `(status, starts_at)` and knows nothing about
`id`, so rows arrive already sorted by `starts_at` and only need reordering
*within* each group that shares a `starts_at`. That is what `Presorted Key`
means, and it is why the sort costs 27kB and a rounding error of time rather
than sorting the whole result. Putting `id` into the index would remove the
node; it is not worth an index column to save 0.02 ms.

### The same query at `OFFSET 10000`

```
Limit  (actual time=8.674..8.681 rows=20)
  Buffers: shared hit=635
  ->  Sort  (actual time=7.031..7.966 rows=10020)
        Sort Method: quicksort  Memory: 2155kB
        ->  Seq Scan on events  (actual time=0.682..4.856 rows=13334)
              Filter: (status = 'PUBLISHED'::text)
              Rows Removed by Filter: 6666
Execution Time: 8.704 ms
```

**The planner abandons the index entirely.** To reach row 10,001 through the
index it would have to walk ten thousand index entries and fetch each heap row
individually, so it decides a sequential scan plus one full quicksort is
cheaper — and it is right. The cost of that decision, against the first page:

| | `OFFSET 0` | `OFFSET 10000` |
| --- | --- | --- |
| Access | Index Scan | **Seq Scan** |
| Sort | Incremental, 27kB | Full, 2155kB |
| Rows read | 21 | 13,334 |
| Buffers | 3 | 635 |
| Time | 0.075 ms | **8.704 ms** |

116 times slower for the same twenty rows. This is the offset-pagination
ceiling from section 2, measured rather than asserted: the index helps at the
front of the list and stops helping at depth. Keyset pagination
(`WHERE starts_at > :last`) stays on the index at any depth, which is exactly
what it buys. Not needed now, and now there is a number attached to the day it
is.

4. `curl` with no token against both public routes, to prove it outside the
   test harness.

## 9. Carried forward

- **Still no rate limiting.** This slice creates the first anonymous surface in
  the project, and Phase 5's Redis limiter is what it is waiting for. Section 8
  of the brief recorded it as an accepted risk; it is now a live one.
- **Offset pagination** is in place, keyset is not. Fine now, named for later.
- **The listing shows no price.** Adding "from N credits" needs an aggregate,
  not a loop, and the spec does not ask for it.


---

# Slice 4 — Credits

**Drafted, awaiting review.** Nothing below is in the project yet.

## The story this slice tells

**In business terms.** Tickets cost something. This project does not take real
money — the amendment in `CLAUDE.md` settled that — so it uses an internal
currency. Every account carries a **credit balance**. New accounts start with a
handful so the platform is usable from the first minute, and an **administrator
can top anyone up**, which stands in for the payment provider a real system
would have.

Nothing spends credits yet. Slice 6 does that. This slice exists so that when
the spending arrives, the balance is already a real column with a real rule
attached to it: **it can never go below zero.** That is the same shape of
promise as the ticket counter, on a different table, and Phase 4 will have to
hold both at once.

## What ships

- Migration 7: `users.credits`, `NOT NULL DEFAULT 0`, `CHECK (credits >= 0)`.
- `STARTING_CREDITS` in the environment, applied at registration.
- `credits` on every user response.
- `POST /users/:userId/credits` — `ADMIN` only.

## Suggested order

1. Migration 7
2. `STARTING_CREDITS` through `env.validation.ts` and `app.config.ts`
3. The entity column and `UserResponse`
4. `UsersService.create` and `UsersService.grantCredits`
5. `CreditsController` and `CreditsModule`
6. Tests

## 1. Migration 7

**In business terms.** Give every account a wallet, start it empty, and make it
impossible for the database to hold a negative one.

```js
// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.alterTable('users', (table) => {
    table.integer('credits').notNullable().defaultTo(0);
  });

  await knex.raw(`
    ALTER TABLE users
      ADD CONSTRAINT users_credits_non_negative
      CHECK (credits >= 0)
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw(
    'ALTER TABLE users DROP CONSTRAINT users_credits_non_negative',
  );

  await knex.schema.alterTable('users', (table) => {
    table.dropColumn('credits');
  });
};
```

**`DEFAULT 0` is what makes this an `ALTER TABLE` with no backfill**, exactly
like `users.role` in Phase 2 slice 1. Existing rows get a valid balance for
free, and the constraint can be added in the same migration because every row
already satisfies it.

**`CHECK (credits >= 0)` is the sibling of
`CHECK (quantity_available >= 0)`.** Both say the same thing: a count of
something real cannot be negative, and the database will refuse rather than
trust the application. Slice 6 spends credits and slice 5 spends inventory, and
these two constraints are what stand behind both.

**This `down` is destructive**, like the role migration. Rolling back drops the
column and every balance in it. Worth remembering before running `db:down` on
anything that matters.

**Same reason as `role` for keeping it on `users`.** A balance is one number per
account, so a column, not a table. Section 12 of the brief covers why grants are
not ledgered.

## 2. Configuration

`STARTING_CREDITS` joins `EnvironmentVariables`:

```ts
@Type(() => Number)
@IsInt()
@Min(0)
@Max(1_000_000)
STARTING_CREDITS: number;
```

and `app.config.ts`:

```ts
startingCredits: Number(requiredEnv('STARTING_CREDITS')),
```

plus a line in `.env` and `.env.example`. `STARTING_CREDITS=100` is a reasonable
default: enough to buy a few tickets at the prices in the slice 2 examples.

**Why the `app` namespace rather than a new one.** A fourth `registerAs` block
for a single number is noise. If credits gain more configuration later — an
expiry, a grant ceiling — they earn their own namespace then.

**`@Min(0)` allows zero on purpose.** A deployment that wants new users to start
empty and be granted explicitly should be able to say so without a code change.

## 3. The balance appears on the user

The entity gains one column:

```ts
@Column({ type: 'int', default: 0 })
credits: number;
```

and `UserResponse` gains one field:

```ts
export interface UserResponse {
  id: string;
  email: string;
  role: Role;
  organizationId: string | null;
  credits: number;
}
```

**`user.response.spec.ts` will fail, and that is the test working.** It asserts
the whole object with `toEqual` precisely so that a column added later cannot
slip into or out of the response unnoticed. The comment in that file says so.
Update the two expectations to include `credits`; do not weaken the assertion to
`toMatchObject`.

**Is the balance sensitive?** It is the caller's own balance on `GET /auth/me`,
and the only other place a `UserResponse` is produced is registration and the
admin grant. No route hands one user's response to a different user, so nothing
leaks. Worth checking again in slice 5 if a reservation ever embeds its owner.

## 4. The starting balance

`UsersService.create` is the single place a user row is born — registration and
`seed:admin` both go through it — so the balance is set there:

```ts
constructor(
  @InjectRepository(User)
  private readonly usersRepo: Repository<User>,
  @Inject(appConfig.KEY)
  private readonly appConfiguration: ConfigType<typeof appConfig>,
) {}

async create(
  email: string,
  passwordHash: string,
  role: Role = Role.User,
): Promise<User> {
  const user = this.usersRepo.create({
    email,
    passwordHash,
    role,
    credits: this.appConfiguration.startingCredits,
  });

  return this.usersRepo.save(user);
}
```

`UsersModule` adds `ConfigModule.forFeature(appConfig)`.

**Setting it explicitly rather than leaning on the database default** is not
redundant. `save()` returns the object it was handed plus whatever the driver
sends back; a column filled in by a `DEFAULT` clause is not necessarily among
them. Registration returns `toUserResponse(user)` immediately, so an unset
`credits` would surface as `undefined` in the response body while the row in the
database was correct — a confusing bug to chase. The database default still
matters, for the migration's sake.

## 5. The grant, and a contrast worth noticing

**In business terms.** An administrator tops up an account. Two administrators
doing it at the same moment must both land.

```ts
// Relative, so two concurrent grants both land.
async grantCredits(id: string, amount: number): Promise<User> {
  const { affected } = await this.usersRepo.increment(
    { id },
    'credits',
    amount,
  );

  if (affected === 0) {
    throw new NotFoundException(USER_NOT_FOUND);
  }

  const user = await this.findById(id);

  if (user === null) {
    throw new NotFoundException(USER_NOT_FOUND);
  }

  return user;
}
```

`Repository.increment` is confirmed present in the installed TypeORM 1.1.0
typings and emits `SET credits = credits + :value`.

**This is the same statement shape slice 5 will deliberately get wrong**, and
the difference is the whole point:

| | Grant (slice 4) | Reserve (slice 5) |
| --- | --- | --- |
| SQL | `credits = credits + :n` | `quantity_available = quantity_available - :n` |
| Atomic? | yes | yes |
| Correct? | **yes** | **no** |

An increment has no lower bound to cross, so atomicity is all it needs. A
decrement does, and atomicity alone does not supply it — the row can still go
negative, and only the `CHECK` catches it, as a `500`. What is missing is a
**guard in the `WHERE`**, and adding it is Phase 4's one-line fix. Seeing the
correct form here first makes the broken one in slice 5 much easier to read.

**`affected === 0` is how a missing user is detected**, which is the same
check-the-row-count pattern `renameForCaller` established in Phase 2. It costs
nothing: the `UPDATE` had to run anyway, and a separate existence check first
would be a second query and a race.

**The re-read is for the response only.** Between the `UPDATE` and the `SELECT`
another grant could land, so the balance returned may already be higher than
this grant produced. That is fine — it is a display value, and it is never
wrong, only possibly newer. Anything that must be exact will read inside a
transaction, which is slice 6's problem.

**Granting is not idempotent.** Two identical requests grant twice. A real
system takes an idempotency key; recorded here as a known simplification rather
than left to be discovered.

**Nothing stops an admin granting to themselves.** Admins are trusted in this
model, and inventing a separation-of-duties rule would be inventing a business
rule. Named so it is a decision rather than an oversight.

## 6. Where the endpoint lives, and the cycle it avoids

**In business terms.** The route is `POST /users/:userId/credits`, so the
obvious home is a controller in `UsersModule`.

That does not work:

```
AuthModule  ──imports──▶  UsersModule
UsersModule ──imports──▶  AuthModule     (for JwtAuthGuard / RolesGuard)
```

`@UseGuards` builds guards in the **controller's own module injector**, the
lesson from Phase 2 slice 2, so a controller in `UsersModule` needs `AuthModule`
imported there. `AuthModule` already imports `UsersModule`. `CLAUDE.md` is
explicit: *"No circular module imports; if one appears, the boundary is wrong."*

So a small module owns the endpoint:

```ts
@Module({
  imports: [AuthModule, UsersModule],
  controllers: [CreditsController],
})
export class CreditsModule {}
```

```
CreditsModule ──▶ AuthModule ──▶ UsersModule
      └──────────────────────────────▲
```

Acyclic. `UsersModule` stays what it has been since Phase 1: the only thing that
writes the `users` table, with no HTTP surface of its own.

**No `CreditsService`.** The controller calls `UsersService.grantCredits`
directly, because a service that only forwards one call is a layer for its own
sake. `grantCredits` belongs on `UsersService` for the same reason `setRole`
does: writes to `users` stay in one place.

## 7. The endpoint

```ts
export class GrantCreditsDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  amount: number;
}
```

```ts
@Controller('users/:userId/credits')
@UseGuards(JwtAuthGuard, RolesGuard)
export class CreditsController {
  constructor(private readonly usersService: UsersService) {}

  @Post()
  @Roles(Role.Admin)
  async grant(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: GrantCreditsDto,
  ): Promise<UserResponse> {
    return toUserResponse(
      await this.usersService.grantCredits(userId, dto.amount),
    );
  }
}
```

**`@Min(1)`** rejects a zero grant, which does nothing, and a negative one,
which would be a deduction wearing a grant's name. Taking credits away is a
different operation with different rules and it is not in scope.

**`@Max(1_000_000)` is an overflow guard, not a policy.** `credits` is a
Postgres `integer`, so it tops out at 2,147,483,647. A fat-fingered grant past
that raises SQLSTATE `22003`, which nothing translates, so the client would see
a `500`. The ceiling makes a single silly request a clean `400` instead.

**A gap this leaves:** repeated grants can still sum past the limit and hit that
`22003`. Closing it properly means either `bigint` or translating `22003` in
`postgres-error.ts` the way `23505` and `23503` already are. Neither is needed
for anything Phase 3 does; recorded so the `500` is not a surprise if it ever
appears.

**`ADMIN` only, so a plain customer gets `403`** and an unknown user id gets
`404`. Wrong *kind* of account is `403`; a `404` here would be dishonest,
because an admin is allowed to know whether an account exists.

## 8. Tests

`backend/test/credits.e2e-spec.ts`.

**The starting balance**

- a freshly registered user's response carries `credits` equal to
  `STARTING_CREDITS`
- `GET /auth/me` reports the same number
- the row in the database agrees with the response

**Granting**

- unauthenticated `401`; a plain customer `403`; an `ORGANIZER` `403`
- an admin grants, and the response shows the new balance
- two grants **accumulate** rather than overwrite
- an unknown user id returns `404`, a malformed one `400`
- `amount: 0`, `amount: -5` and `amount: 1.5` all return `400`
- a body carrying `credits` instead of `amount` returns `400`

**The constraint, not the code**

- a raw `UPDATE users SET credits = -1` is refused by the database

**Unit**

- `user.response.spec.ts` updated: both `toEqual` assertions now include
  `credits`, and the assertion stays whole-object

## 9. How this gets verified

1. `typecheck`, `typecheck:db`, `lint`, `build` clean.
2. `\d users`: the `credits` column, its default, and
   `users_credits_non_negative`.
3. `db:down` then `db:up` — and **`seed:admin` re-run afterwards is not enough
   here**, because the rollback drops balances for every user, not just the
   admin. Same destructive-`down` note as the role migration.
4. Full unit and e2e suites green.
5. Boot with `STARTING_CREDITS` missing, and confirm the process refuses to
   start with a readable report rather than defaulting to something.

## 10. Carried forward

- **Grants are not ledgered.** `payments` in slice 6 records only what
  reservations consumed, so a balance cannot be reconciled against its history.
  Deliberate, per section 12 of the brief.
- **No idempotency key** on the grant.
- **`integer` overflow** on accumulated grants is untranslated.
- **The second hot row now exists.** From slice 6 a single confirm touches both
  `users.credits` and `ticket_types.quantity_available`. `CLAUDE.md` already
  flags that consistent lock ordering is what keeps that from deadlocking, and
  this is the slice where the second of the two rows appeared.


---

# Slice 5 — Reservations

**Done and verified, 2026-09-20.**

## What ships

- Migration 8: `reservations`.
- `POST /reservations`, `GET /reservations`, `POST /reservations/:id/cancel`.
- `RESERVATION_TTL_MINUTES` in the environment.
- The **deliberately naive decrement** from section 11, marked in the code.

## 1. Migration 8

```js
// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.createTable('reservations', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));

    table
      .uuid('user_id')
      .notNullable()
      .references('id')
      .inTable('users')
      .onDelete('RESTRICT');

    table
      .uuid('ticket_type_id')
      .notNullable()
      .references('id')
      .inTable('ticket_types')
      .onDelete('RESTRICT');

    table.integer('quantity').notNullable();
    table.text('status').notNullable().defaultTo('PENDING');
    table.timestamp('expires_at', { useTz: true }).notNullable();

    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
    table
      .timestamp('updated_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());

    table.index(['user_id'], 'reservations_user_id_index');
    table.index(['status', 'expires_at'], 'reservations_status_expires_at_index');
  });

  await knex.raw(`
    ALTER TABLE reservations
      ADD CONSTRAINT reservations_quantity_positive
      CHECK (quantity > 0)
  `);

  await knex.raw(`
    ALTER TABLE reservations
      ADD CONSTRAINT reservations_status_check
      CHECK (status IN ('PENDING', 'CONFIRMED', 'EXPIRED', 'CANCELLED'))
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw(
    'ALTER TABLE reservations DROP CONSTRAINT reservations_status_check',
  );
  await knex.raw(
    'ALTER TABLE reservations DROP CONSTRAINT reservations_quantity_positive',
  );

  await knex.schema.dropTable('reservations');
};
```

## 2. `src/reservation/reservation-status.ts`

```ts
export enum ReservationStatus {
  Pending = 'PENDING',
  Confirmed = 'CONFIRMED',
  Expired = 'EXPIRED',
  Cancelled = 'CANCELLED',
}
```

## 3. `src/reservation/reservation.entity.ts`

```ts
import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { TicketType } from '../ticket-type/ticket-type.entity.js';
import { User } from '../users/user.entity.js';
import { ReservationStatus } from './reservation-status.js';

@Entity('reservations')
export class Reservation {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', name: 'user_id' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Column({ type: 'uuid', name: 'ticket_type_id' })
  ticketTypeId: string;

  @ManyToOne(() => TicketType, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'ticket_type_id' })
  ticketType: TicketType;

  @Column({ type: 'int' })
  quantity: number;

  @Column({ type: 'text', default: ReservationStatus.Pending })
  status: ReservationStatus;

  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
```

## 4. `src/reservation/dto/reservation.dto.ts`

```ts
import { Type } from 'class-transformer';
import { IsInt, IsUUID, Max, Min } from 'class-validator';

export const MAX_TICKETS_PER_RESERVATION = 10;

export class CreateReservationDto {
  @IsUUID()
  ticketTypeId: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_TICKETS_PER_RESERVATION)
  quantity: number;
}
```

## 5. `src/reservation/dto/reservation-response.dto.ts`

```ts
import { Reservation } from '../reservation.entity.js';
import { ReservationStatus } from '../reservation-status.js';

export interface ReservationResponse {
  id: string;
  userId: string;
  ticketTypeId: string;
  quantity: number;
  status: ReservationStatus;
  expiresAt: string;
  createdAt: string;
}

export function toReservationResponse(
  reservation: Reservation,
): ReservationResponse {
  return {
    id: reservation.id,
    userId: reservation.userId,
    ticketTypeId: reservation.ticketTypeId,
    quantity: reservation.quantity,
    status: reservation.status,
    expiresAt: reservation.expiresAt.toISOString(),
    createdAt: reservation.createdAt.toISOString(),
  };
}
```

## 6. Environment

`env.validation.ts`:

```ts
@Type(() => Number)
@IsInt()
@Min(1)
@Max(1440)
RESERVATION_TTL_MINUTES: number;
```

`app.config.ts`:

```ts
reservationTtlMinutes: Number(requiredEnv('RESERVATION_TTL_MINUTES')),
```

`.env` and `.env.example`:

```
RESERVATION_TTL_MINUTES=15
```

## 7. `src/reservation/reservation.service.ts`

```ts
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { appConfig } from '../config/app.config.js';
import { EventStatus } from '../event/events-status.js';
import { TicketType } from '../ticket-type/ticket-type.entity.js';
import type { CreateReservationDto } from './dto/reservation.dto.js';
import { Reservation } from './reservation.entity.js';
import { ReservationStatus } from './reservation-status.js';

const RESERVATION_NOT_FOUND = 'Reservation not found';
const TICKET_TYPE_NOT_FOUND = 'Ticket type not found';

@Injectable()
export class ReservationService {
  constructor(
    @InjectRepository(Reservation)
    private readonly reservationsRepo: Repository<Reservation>,
    private readonly dataSource: DataSource,
    @Inject(appConfig.KEY)
    private readonly appConfiguration: ConfigType<typeof appConfig>,
  ) {}

  async createForCaller(
    userId: string,
    dto: CreateReservationDto,
  ): Promise<Reservation> {
    return this.dataSource.transaction(async (manager) => {
      const ticketType = await manager.findOne(TicketType, {
        where: {
          id: dto.ticketTypeId,
          event: { status: EventStatus.Published },
        },
      });

      if (ticketType === null) {
        throw new NotFoundException(TICKET_TYPE_NOT_FOUND);
      }

      // NAIVE ON PURPOSE — Phase 4 adds `AND quantity_available >= :quantity`
      // and an affected-row check. Until then this can drive the column
      // negative and trip ticket_types_available_within_total.
      await manager.decrement(
        TicketType,
        { id: ticketType.id },
        'quantityAvailable',
        dto.quantity,
      );

      return manager.save(
        manager.create(Reservation, {
          userId,
          ticketTypeId: ticketType.id,
          quantity: dto.quantity,
          status: ReservationStatus.Pending,
          expiresAt: new Date(
            Date.now() +
              this.appConfiguration.reservationTtlMinutes * 60 * 1000,
          ),
        }),
      );
    });
  }

  async listForCaller(
    userId: string,
    limit: number,
    offset: number,
  ): Promise<[Reservation[], number]> {
    return this.reservationsRepo.findAndCount({
      where: { userId },
      order: { createdAt: 'DESC', id: 'ASC' },
      take: limit,
      skip: offset,
    });
  }

  async cancelForCaller(id: string, userId: string): Promise<Reservation> {
    return this.dataSource.transaction(async (manager) => {
      const reservation = await manager.findOne(Reservation, {
        where: { id, userId },
        lock: { mode: 'pessimistic_write' },
      });

      if (reservation === null) {
        throw new NotFoundException(RESERVATION_NOT_FOUND);
      }

      if (reservation.status !== ReservationStatus.Pending) {
        throw new ConflictException(
          'Only a pending reservation can be cancelled',
        );
      }

      await manager.increment(
        TicketType,
        { id: reservation.ticketTypeId },
        'quantityAvailable',
        reservation.quantity,
      );

      reservation.status = ReservationStatus.Cancelled;

      return manager.save(reservation);
    });
  }
}
```

## 8. `src/reservation/reservation.controller.ts`

```ts
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUserId } from '../auth/current-user-id.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto.js';
import { paginated, type Paginated } from '../common/types/paginated.js';
import { CreateReservationDto } from './dto/reservation.dto.js';
import {
  type ReservationResponse,
  toReservationResponse,
} from './dto/reservation-response.dto.js';
import { ReservationService } from './reservation.service.js';

// Scoped by user id from the token: the direct ownership shape, not the
// organizational one the rest of Phase 3 uses. No RolesGuard, any account may
// buy.
@Controller('reservations')
@UseGuards(JwtAuthGuard)
export class ReservationController {
  constructor(private readonly reservationService: ReservationService) {}

  @Post()
  async create(
    @CurrentUserId() userId: string,
    @Body() dto: CreateReservationDto,
  ): Promise<ReservationResponse> {
    return toReservationResponse(
      await this.reservationService.createForCaller(userId, dto),
    );
  }

  @Get()
  async list(
    @CurrentUserId() userId: string,
    @Query() query: PaginationQueryDto,
  ): Promise<Paginated<ReservationResponse>> {
    const [reservations, total] = await this.reservationService.listForCaller(
      userId,
      query.limit,
      query.offset,
    );

    return paginated(
      reservations.map(toReservationResponse),
      total,
      query,
    );
  }

  @Post(':id/cancel')
  async cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUserId() userId: string,
  ): Promise<ReservationResponse> {
    return toReservationResponse(
      await this.reservationService.cancelForCaller(id, userId),
    );
  }
}
```

## 9. `src/reservation/reservation.module.ts`

```ts
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { appConfig } from '../config/app.config.js';
import { TicketType } from '../ticket-type/ticket-type.entity.js';
import { Reservation } from './reservation.entity.js';
import { ReservationController } from './reservation.controller.js';
import { ReservationService } from './reservation.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([Reservation, TicketType]),
    ConfigModule.forFeature(appConfig),
    AuthModule,
  ],
  controllers: [ReservationController],
  providers: [ReservationService],
  exports: [ReservationService],
})
export class ReservationModule {}
```

`AppModule` imports `ReservationModule`.

## 10. Tests

`backend/test/reservations.e2e-spec.ts`.

**Creating**

- unauthenticated `401`
- a plain customer succeeds: reserving is not role-gated
- `quantityAvailable` falls by exactly the quantity reserved
- the reservation comes back `PENDING` with an `expiresAt` in the future
- a tier on a **`DRAFT`** event returns `404`
- an unknown ticket type id returns `404`, a malformed one `400`
- `quantity: 0`, `quantity: 11` and a missing `ticketTypeId` all return `400`
- a body carrying `userId` or `status` returns `400`

**The naive decrement, recorded rather than hidden**

- reserving the last ticket succeeds and leaves `quantity_available` at `0`
- reserving again returns **`500`**, and `quantity_available` is still `0`
  because the transaction rolled back. This test asserts the current broken
  behaviour on purpose; Phase 4 changes it to `409` and changes this test

**Listing**

- returns only the caller's own reservations, newest first
- another user's reservation is absent
- paginated with the same DTO and the same limits as `GET /events`

**Cancelling**

- returns the inventory: `quantity_available` goes back up by the quantity
- the reservation becomes `CANCELLED`
- cancelling twice returns `409`
- **another user's** reservation returns `404`, and the row is unchanged

**The constraints, not the code**

- a raw `INSERT` with `quantity = 0` is refused
- a raw `UPDATE ... SET status = 'REFUNDED'` is refused
- a raw `DELETE` of a ticket type that has reservations is refused

---

# Slice 6 — Confirm and payments

**Done and verified, 2026-09-20.**

## What ships

- Migration 9: `payments`.
- `POST /reservations/:id/confirm`.
- The credit deduction in the **guarded** form, which is what Phase 4 will give
  the inventory decrement.

## 1. Migration 9

```js
// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.createTable('payments', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));

    table
      .uuid('reservation_id')
      .notNullable()
      .unique({ indexName: 'payments_reservation_id_unique' })
      .references('id')
      .inTable('reservations')
      .onDelete('RESTRICT');

    table
      .uuid('user_id')
      .notNullable()
      .references('id')
      .inTable('users')
      .onDelete('RESTRICT');

    table.integer('amount_credits').notNullable();

    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
    table
      .timestamp('updated_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());

    table.index(['user_id'], 'payments_user_id_index');
  });

  await knex.raw(`
    ALTER TABLE payments
      ADD CONSTRAINT payments_amount_positive
      CHECK (amount_credits > 0)
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw(
    'ALTER TABLE payments DROP CONSTRAINT payments_amount_positive',
  );

  await knex.schema.dropTable('payments');
};
```

## 2. `src/payment/payment.entity.ts`

```ts
import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Reservation } from '../reservation/reservation.entity.js';
import { User } from '../users/user.entity.js';

@Entity('payments')
export class Payment {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', name: 'reservation_id' })
  reservationId: string;

  @ManyToOne(() => Reservation, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'reservation_id' })
  reservation: Reservation;

  @Column({ type: 'uuid', name: 'user_id' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Column({ type: 'int' })
  amountCredits: number;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
```

## 3. `src/payment/dto/payment-response.dto.ts`

```ts
import { Payment } from '../payment.entity.js';

export interface PaymentResponse {
  id: string;
  reservationId: string;
  userId: string;
  amountCredits: number;
  createdAt: string;
}

export function toPaymentResponse(payment: Payment): PaymentResponse {
  return {
    id: payment.id,
    reservationId: payment.reservationId,
    userId: payment.userId,
    amountCredits: payment.amountCredits,
    createdAt: payment.createdAt.toISOString(),
  };
}
```

## 4. `src/reservation/dto/confirmation-response.dto.ts`

```ts
import {
  type PaymentResponse,
  toPaymentResponse,
} from '../../payment/dto/payment-response.dto.js';
import { Payment } from '../../payment/payment.entity.js';
import { Reservation } from '../reservation.entity.js';
import {
  type ReservationResponse,
  toReservationResponse,
} from './reservation-response.dto.js';

export interface ConfirmationResponse {
  reservation: ReservationResponse;
  payment: PaymentResponse;
}

export function toConfirmationResponse(
  reservation: Reservation,
  payment: Payment,
): ConfirmationResponse {
  return {
    reservation: toReservationResponse(reservation),
    payment: toPaymentResponse(payment),
  };
}
```

## 5. `confirmForCaller` in `reservation.service.ts`

```ts
async confirmForCaller(
  id: string,
  userId: string,
): Promise<{ reservation: Reservation; payment: Payment }> {
  return this.dataSource.transaction(async (manager) => {
    const reservation = await manager.findOne(Reservation, {
      where: { id, userId },
      lock: { mode: 'pessimistic_write' },
    });

    if (reservation === null) {
      throw new NotFoundException(RESERVATION_NOT_FOUND);
    }

    if (reservation.status !== ReservationStatus.Pending) {
      throw new ConflictException(
        'Only a pending reservation can be confirmed',
      );
    }

    if (reservation.expiresAt.getTime() <= Date.now()) {
      throw new ConflictException('Reservation has expired');
    }

    const ticketType = await manager.findOneByOrFail(TicketType, {
      id: reservation.ticketTypeId,
    });

    const amountCredits = ticketType.priceCredits * reservation.quantity;

    // Guarded and atomic: the form Phase 4 will give the inventory decrement.
    const { affected } = await manager
      .createQueryBuilder()
      .update(User)
      .set({ credits: () => 'credits - :amount' })
      .where('id = :userId')
      .andWhere('credits >= :amount')
      .setParameters({ userId, amount: amountCredits })
      .execute();

    if (affected === 0) {
      throw new ConflictException('Not enough credits');
    }

    const payment = await manager.save(
      manager.create(Payment, {
        reservationId: reservation.id,
        userId,
        amountCredits,
      }),
    );

    reservation.status = ReservationStatus.Confirmed;

    return { reservation: await manager.save(reservation), payment };
  });
}
```

## 6. The controller method

```ts
@Post(':id/confirm')
async confirm(
  @Param('id', ParseUUIDPipe) id: string,
  @CurrentUserId() userId: string,
): Promise<ConfirmationResponse> {
  const { reservation, payment } =
    await this.reservationService.confirmForCaller(id, userId);

  return toConfirmationResponse(reservation, payment);
}
```

## 7. Module

`ReservationModule` gains `Payment` and `User`:

```ts
imports: [
  TypeOrmModule.forFeature([Reservation, TicketType, Payment, User]),
  ConfigModule.forFeature(appConfig),
  AuthModule,
],
```

No `PaymentModule`: nothing outside a confirmation writes the ledger, and a
module with one entity and no routes would be a folder pretending to be a
boundary. It gets one when something reads payments.

## 8. Lock ordering

| Path | Locks, in order |
| --- | --- |
| create | `ticket_types` |
| cancel | `reservations` → `ticket_types` |
| confirm | `reservations` → `users` |

No two paths take the same pair in opposite order, so there is no deadlock
cycle today. Phase 4 adds contention to `ticket_types` and this table is where
the check starts.

## 9. Tests

`backend/test/confirmation.e2e-spec.ts`.

**Confirming**

- a pending reservation becomes `CONFIRMED` and a payment row appears
- the balance falls by `priceCredits × quantity`, verified against the row
- `quantityAvailable` does **not** move: the inventory went at creation
- the payment's `amountCredits` matches what left the balance

**Refusing**

- a balance below the cost returns `409`, **and nothing moved**: no payment row,
  the reservation is still `PENDING`, the balance unchanged
- confirming twice returns `409`
- confirming a `CANCELLED` reservation returns `409`
- an **expired** reservation returns `409` (`expires_at` set into the past with
  a direct `UPDATE`)
- **another user's** reservation returns `404`
- unauthenticated `401`

**The constraints, not the code**

- a raw second `INSERT` into `payments` for the same `reservation_id` is refused
  by `payments_reservation_id_unique`
- a raw `UPDATE users SET credits = credits - <too much>` is refused by
  `users_credits_non_negative`
- a raw `DELETE` of a reservation that has a payment is refused

## 10. Verification for both slices

**Done, 2026-09-20.**

1. `typecheck`, `typecheck:db`, `lint`, `build` clean.
2. `\d reservations`: `reservations_status_expires_at_index`,
   `reservations_user_id_index`, both foreign keys `RESTRICT`, and both
   `CHECK`s. `\d payments`: `payments_reservation_id_unique`,
   `payments_user_id_index`, both foreign keys `RESTRICT`, and
   `payments_amount_positive`.
3. `db:down` rolled batch 8 back (2 migrations), `db:up` reapplied it.
4. **39 unit tests** and **184 end-to-end tests** green, 37 of them new across
   `reservations.e2e-spec.ts` and `confirmation.e2e-spec.ts`.
5. The overselling test asserts a **`500`** on purpose, and the log shows the
   constraint firing:

   ```
   ERROR [AllExceptionsFilter] POST /api/v1/reservations 500
   QueryFailedError: new row for relation "ticket_types" violates check
   constraint "ticket_types_available_within_total"
   ```

   The data stayed truthful: `quantity_available` was still `0` and only one
   reservation row existed, because the transaction rolled the partial work
   back. That is the Phase 3 record; Phase 4 turns it into a `409` and changes
   that test with it.

---

## Logjika e biznesit, për të dy slice-t

**Slice 5 — rezervimi.** Një klient sheh koncertin dhe thotë "dua 2 bileta VIP".
Në atë çast biletat **hiqen nga stoku menjëherë**, para se të paguajë asgjë. Kjo
është zgjedhja qendrore e gjithë projektit: po të prisnim pagesën, dy veta do të
mbërrinin te arka për të njëjtën biletë të fundit dhe njëri do të zhgënjehej pasi
kishte futur kartën. Ndaj rezervimi `PENDING` **mban** stokun.

Por një mbajtje pa afat do të thotë që dikush bllokon njëmijë bileta dhe nuk
paguan kurrë. Prandaj çdo rezervim lind me një `expires_at` — pesëmbëdhjetë
minuta — dhe koha shkruhet në rresht, jo llogaritet gjatë leximit, që Phase 6 të
mund t'i gjejë me një query të indeksuar.

Nëse klienti heq dorë, **anulimi ia kthen biletat stokut**. `CANCELLED`,
`CONFIRMED` dhe `EXPIRED` janë gjendje përfundimtare: asnjë kalim nuk del prej
tyre. Kjo rregull e vetme është ajo që e bën punën e skadimit të Phase 6 të sigurt
të ekzekutohet dy herë — ajo kontrollon gjendjen para se të veprojë, dhe një
rezervim tashmë i konfirmuar thjesht anashkalohet.

**Zbritja këtu është shkruar keq me qëllim.** Nuk ka asnjë kontroll nëse ka
bileta të mjaftueshme — thjesht zbret. Kur biletat mbarojnë, kolona përpiqet të
shkojë negative, `CHECK (quantity_available >= 0)` e ndalon, dhe klienti merr një
`500` të shëmtuar. Të dhënat mbeten të sakta; vetëm mesazhi është i keq. Phase 4
e ndreq me një rresht dhe atëherë matet ndryshimi mes "para" dhe "pas", në vend
që të lexohet teoria. Testi i mbivendosjes e pohon `500`-shin **qëllimisht** —
Phase 4 e kthen në `409` dhe ndryshon edhe atë test.

**Slice 6 — konfirmimi.** Klienti paguan. Tre gjëra ndodhin bashkë ose nuk
ndodhin fare: kreditet zbriten, shkruhet një rresht në regjistrin `payments`, dhe
rezervimi bëhet `CONFIRMED`. Stoku nuk preket, sepse biletat ikën që kur u
rezervuan.

Këtu zbritja **është** e shkruar siç duhet:

```sql
UPDATE users SET credits = credits - :cost WHERE id = :id AND credits >= :cost
```

Kushti `AND credits >= :cost` është pikërisht rreshti që mungon te slice 5. Nëse
nuk ka lekë mjaftueshëm, asnjë rresht nuk preket, `affected` është `0`, dhe
kthehet `409`. Ky është kontrasti që përgatit Phase 4: e sakta dhe e gabuara janë
e njëjta deklaratë, me një kusht ndryshim.

`UNIQUE (reservation_id)` te `payments` e bën të pamundur ngarkimin dy herë të të
njëjtit rezervim — jo si diçka që kodi duhet ta mbajë mend, por si diçka që baza
e të dhënave e refuzon. Phase 6 dhe Phase 7 do të mbështeten pikërisht mbi këtë
për idempotencë.

Dhe `RESTRICT` kudo: nuk fshin dot një përdorues që ka rezervime, as një tier që
ka bileta të shitura, as një rezervim që ka pagesë. Një rezervim është shënimi i
diçkaje që **ndodhi**; fshirja e tij do të shkatërronte histori, dhe `CASCADE` do
ta bënte në heshtje.
