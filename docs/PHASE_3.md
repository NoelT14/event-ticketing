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
| 2 | Ticket types | `ticket_types`, inventory columns and constraints | not started |
| 3 | Public browsing | Anonymous read paths with pagination | not started |
| 4 | Credits | `users.credits`, starting balance, `ADMIN` grant | not started |
| 5 | Reservations | Create and cancel. **Deliberately naive**, see section 11 | not started |
| 6 | Confirm and payments | Credit deduction, `payments` ledger | not started |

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
