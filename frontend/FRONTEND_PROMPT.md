# Frontend build prompt — Event Ticketing Platform

Paste this whole file as the opening message of a fresh session. It is
self-contained: it assumes no knowledge of the backend, and nothing in
`backend/docs/` needs to be read. Those documents are the backend's own
phase-by-phase record and are **out of scope here**.

---

## Who you are and what you are building

You are a senior frontend engineer. You are building the React client for an
event ticketing platform whose backend is already finished, running and tested.
The owner is a junior developer using this project to learn; explaining *why* a
choice was made matters as much as shipping it.

The client's job is to exercise the real API end to end: browse events, sign in,
hold tickets, pay with credits, and run a venue. It is not a design exercise.

**You do not touch the backend.** It is a separate workspace. If a screen seems
to need an endpoint that does not exist, stop and say so rather than inventing
one or changing the server.

---

## The product, in one paragraph

A venue (an **organization**) puts on **events**. Each event sells one or more
**ticket types** — "General" at 25 credits, "VIP" at 90 — each with its own
price and its own stock. A customer makes a **reservation** against one ticket
type; the tickets leave the pool **immediately**, before any payment, and the
reservation holds them until it expires. Confirming deducts **credits** (an
internal currency, not real money) and writes a **payment**. Cancelling returns
the tickets.

Three roles: `USER` (a customer), `ORGANIZER` (belongs to exactly one
organization), `ADMIN` (global).

---

## Current state of this workspace

`frontend/` is a Vite + React 19 + TypeScript scaffold with almost nothing in it:

```
src/main.tsx
src/App.tsx          a health-check page, throwaway
src/api/client.ts    apiGet + ApiError + the error envelope types — KEEP, extend
src/App.css
src/index.css
```

Scripts: `npm run dev`, `npm run build` (`tsc -b && vite build`), `npm run lint`
(oxlint). Dependencies today are only `react` and `react-dom`.

`vite.config.ts` proxies `/api` to `http://localhost:3000`. **Read its comment
before changing anything about URLs** — it explains why the app uses relative
paths only and why the backend configures no CORS.

### Running the backend

From the repository root:

```bash
docker compose up -d                 # PostgreSQL
cd backend && npm install
npm run db:up                        # migrations
npm run seed:admin                   # the first ADMIN account
npm run start:dev                    # http://localhost:3000/api/v1
```

Then `cd frontend && npm run dev` on port 5173.

---

## Hard rules

These are not style preferences. Breaking any of them is a defect.

1. **No `any`.** TypeScript is `strict`, and oxlint has `no-explicit-any` as an
   error. Use `unknown` and narrow.
2. **Relative paths only.** Every request goes to `/api/v1/...`. Never an
   absolute host, never a base URL from an env var. The dev proxy and, later,
   Nginx put the API on this app's origin.
3. **Short comments.** One line, only where the code cannot say it itself. No
   paragraph-length comment blocks.
4. **Never trust the client for identity or authority.** Do not send a user id,
   an organization id or a role in a request body. The server reads all three
   from the token. Role-based UI is a *convenience*, never a control: hide a
   button if you like, but the server is what enforces it.
5. **No commits** unless the owner explicitly asks.
6. **Work in vertical slices.** Each slice ends in something you can click
   through in the browser. Never "all the components this week, the wiring
   next".
7. **Ask before inventing.** No new business rules, no screens for endpoints
   that do not exist.

### Dependencies

The project statement says the frontend stays thin and must not grow state
libraries or design systems unless asked. Start with exactly:

- **`react-router`** — several real pages exist; hand-rolling routing is worse
  than one dependency.

Deliberately **not** included, and say so if you want to revisit:

- **No TanStack Query.** Write the fetching hooks by hand. Loading, error and
  refetch states are part of what this project is for.
- **No UI kit, no Tailwind.** Plain CSS. Make it clean and legible, not pretty.
- **No form library.** Controlled inputs, and map the server's field errors.
- **No global state library.** One React context for the session is enough.

---

## The API contract

Base path `/api/v1`. Everything is JSON. Dates are ISO 8601 strings.

### Error envelope — every failure, without exception

```ts
{
  statusCode: number,
  error: string,
  message: string,
  path: string,
  timestamp: string,
  details?: { field: string; constraints: string[] }[]
}
```

`details` is present on validation failures and maps directly onto form fields.
`src/api/client.ts` already models this; extend it rather than redefining it.

### What the status codes mean here

| Code | Meaning in this API |
| --- | --- |
| `400` | Validation. Read `details[]` |
| `401` | No token, or it expired. **Try one refresh, then send the user to login** |
| `403` | **Wrong kind of account.** A customer tried an organizer action |
| `404` | **Either it does not exist, or it is not yours.** Deliberately indistinguishable |
| `409` | A real business answer: sold out, already published, not enough credits, already cancelled |
| `429` | Rate limited (arrives with a later backend phase; handle it now) |

`403` and `404` are the pair that is most often got wrong. A `404` on an event
you do not own is *not* an error state to apologise for — show "not found", not
"forbidden". And never show the raw `message` of a `409` as a crash; those are
expected outcomes with useful text.

### Auth

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| `POST` | `/auth/register` | `{ email, password }` | `201` `UserResponse` |
| `POST` | `/auth/login` | `{ email, password }` | `200` `{ accessToken, expiresIn }` |
| `POST` | `/auth/refresh` | — (cookie) | `200` `{ accessToken, expiresIn }` |
| `POST` | `/auth/logout` | — (cookie) | `204` |
| `GET` | `/auth/me` | — | `200` `UserResponse` |

```ts
interface UserResponse {
  id: string;
  email: string;
  role: 'USER' | 'ORGANIZER' | 'ADMIN';
  organizationId: string | null;
  credits: number;
}
```

Password rules: 12–128 characters. Email is lower-cased and trimmed server-side.

### Public browsing — no token

| Method | Path | Returns |
| --- | --- | --- |
| `GET` | `/events?limit&offset` | `200` `Paginated<EventResponse>` |
| `GET` | `/events/:id` | `200` `EventResponse & { ticketTypes: TicketTypeResponse[] }` |

```ts
interface Paginated<T> { items: T[]; total: number; limit: number; offset: number }

interface EventResponse {
  id: string;
  organizationId: string;
  name: string;
  description: string | null;
  startsAt: string;
  endsAt: string;
  status: 'DRAFT' | 'PUBLISHED';
}

interface TicketTypeResponse {
  id: string;
  eventId: string;
  name: string;
  priceCredits: number;
  quantityTotal: number;
  quantityAvailable: number;
}
```

Only `PUBLISHED` events appear. A draft returns `404` to everyone on this route,
including its own organizer.

`limit` is 1–50 (default 20), `offset` ≥ 0 (default 0). **An unknown query
parameter is a `400`**, so do not append anything the server does not declare.

### Buying — any signed-in account

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| `POST` | `/reservations` | `{ ticketTypeId, quantity }` | `201` `ReservationResponse` |
| `GET` | `/reservations?limit&offset` | — | `200` `Paginated<ReservationResponse>` |
| `POST` | `/reservations/:id/cancel` | — | `201` `ReservationResponse` |
| `POST` | `/reservations/:id/confirm` | — | `201` `{ reservation, payment }` |

```ts
interface ReservationResponse {
  id: string;
  userId: string;
  ticketTypeId: string;
  quantity: number;
  status: 'PENDING' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED';
  expiresAt: string;
  createdAt: string;
}

interface PaymentResponse {
  id: string;
  reservationId: string;
  userId: string;
  amountCredits: number;
  createdAt: string;
}
```

`quantity` is 1–10. `GET /reservations` returns **only the caller's own**.

Confirm returns `409` for: not pending, expired, or not enough credits. Cancel
returns `409` if it is not pending. Both return `404` for someone else's
reservation.

### Organizer — `ORGANIZER` or `ADMIN`

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| `GET` | `/organizations/:id/events?limit&offset` | — | `200` paginated, **drafts included** |
| `POST` | `/organizations/:id/events` | `{ name, description?, startsAt, endsAt }` | `201` |
| `PATCH` | `/events/:id` | any subset of the above | `200` |
| `POST` | `/events/:id/publish` | — | `201` |
| `POST` | `/events/:id/ticket-types` | `{ name, priceCredits, quantityTotal }` | `201` |
| `PATCH` | `/ticket-types/:id` | any subset | `200` |

`name` ≤ 200 chars, `description` ≤ 2000, `endsAt` must be after `startsAt`.
Tier `name` ≤ 100, `priceCredits` ≥ 0, `quantityTotal` ≥ 1, unique per event
(`409` on a duplicate).

**Publishing requires at least one ticket type**, otherwise `409`. Publishing
twice is `409`. `DRAFT → PUBLISHED` is one way; there is no unpublish.

Lowering a tier's `quantityTotal` below what is already sold returns `400` with
a message naming the number.

An organizer belongs to exactly one organization: its id is on
`UserResponse.organizationId`. Using any other id returns `404`.

### Admin

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| `POST` | `/organizations` | `{ name }` | `201` `{ id, name }` |
| `GET` | `/organizations/:id` | — | `200` |
| `PATCH` | `/organizations/:id` | `{ name }` | `200` |
| `POST` | `/organizations/:id/organizers` | `{ userId }` | `204` |
| `POST` | `/users/:userId/credits` | `{ amount }` | `201` `UserResponse` |

`amount` is 1–1 000 000. Organization `name` is globally unique (`409`).

---

## The five things that will bite you

Read this section twice. Everything here is specific to this backend.

### 1. The access token lives in memory and dies on reload

The token is a 15-minute JWT returned in the login response body. **Hold it in a
module variable or context — never in `localStorage` or a cookie you set
yourself.** A token in `localStorage` is readable by any script that gets onto
the page.

The consequence: a page refresh loses it. The session is restored from the
refresh cookie instead, so **the app must call `POST /auth/refresh` once at
startup** and treat a failure as "signed out". Until that call settles, the UI
is in a third state that is neither signed in nor signed out — render it, do not
flash the login screen.

### 2. Two parallel refreshes log the user out

The refresh token rotates on every use, and presenting an already-used one is
treated as theft: the backend revokes **the entire token family** and the user
is signed out for real.

So if three requests return `401` at once and you fire three refreshes, two of
them present a token that the first has just rotated away, and the user is
ejected.

**Refresh must be single-flight.** One in-flight promise, shared by every caller;
everyone awaits the same one and then retries with the new token. Retry a given
request **once**. If the retry also returns `401`, sign out.

This is the single most important piece of code in the client. Write it first,
in slice 0, and write it carefully.

### 3. The displayed availability is advisory; the server is the authority

`quantityAvailable` is a snapshot. During a ticket drop it changes several times
a second, and the number you render was already old when it left the server.

Therefore:

- **Do not disable the reserve button because the count looks like zero**, and do
  not block the request client-side on the count.
- Send the request and handle `409` as a normal, expected outcome with a clear
  message. The backend decides availability inside a single atomic statement;
  that is what makes this safe.
- After any `409` on a reservation, refetch the event detail so the number
  catches up.

The same applies to credits: show the balance, but let `confirm` be the thing
that decides.

### 4. The refresh cookie's shape explains two symptoms

It is `HttpOnly`, `Secure`, `SameSite=Strict`, scoped to the path
`/api/v1/auth`. So:

- **You cannot read it from JavaScript.** That is the point. Session state is
  "do I hold an access token", not "is there a cookie".
- **It is only sent to `/api/v1/auth/*`.** Other endpoints never see it.
- `fetch` does not send cookies cross-origin by default, but through the Vite
  proxy everything is same-origin, so the default is fine. If you ever see the
  refresh call arrive without a cookie, that is the first thing to check.
- `Secure` normally means HTTPS only. Browsers make an exception for
  `localhost`, so it works in development — but if you serve the dev app on a
  LAN address instead of `localhost`, logins will appear to succeed and refresh
  will always fail.

### 5. `expiresAt` is server time, and it is not your decision

A `PENDING` reservation carries `expiresAt`. Show a countdown — it is genuinely
useful — but:

- The clock on the user's machine may be wrong. Never decide anything from it.
- When the countdown hits zero, do not mark it expired locally. Refetch, or just
  let the next `confirm` return `409`.
- A reservation whose countdown has run out may still be `PENDING` in the
  database until a background job sweeps it (a later backend phase). Render what
  the server said.

---

## The slice plan

Each slice is a working application. Do them in order; show the owner the
browser after each one.

### Slice 0 — The spine

No features. Everything else depends on it.

- `react-router` with a layout route and route-level page components.
- Extend `src/api/client.ts` into a full client: `apiGet`, `apiPost`, `apiPatch`,
  each attaching `Authorization: Bearer <token>` when one is held, parsing the
  error envelope into `ApiError`, and `AbortSignal` throughout.
- **The single-flight refresh interceptor** (point 2 above).
- `AuthContext`: `{ status: 'restoring' | 'authenticated' | 'anonymous', user, login, logout }`,
  restoring itself with one `POST /auth/refresh` at startup followed by
  `GET /auth/me`.
- A `<RequireAuth>` and a `<RequireRole>` wrapper, both of which render "not
  found" rather than "forbidden" when the role is wrong — mirroring the server.

**Done when:** every route renders, a hard refresh keeps you signed in, and
nothing flashes the login page on the way.

### Slice 1 — Browse

- `/` — paginated event list, no token required. Name, dates, and a link.
- `/events/:id` — detail with its ticket types: price, remaining, total.
- Loading, empty and error states that say something useful. A `404` here reads
  "this event is not available", never "forbidden".

**Done when:** a signed-out visitor can browse everything that is published, and
a draft id gives a clean not-found.

### Slice 2 — Identity

- `/register`, `/login`, and a header showing the signed-in email, role, credit
  balance and a logout button.
- Field-level errors from `details[]`. A wrong password shows the server's single
  message — do not try to be more specific than it is, because being specific
  there is how account enumeration works.
- Redirect back to the page the user was trying to reach.

**Done when:** register → login → refresh the browser → still signed in →
logout → the session is gone.

### Slice 3 — Buying

- On the event detail, a quantity input (1–10) and a reserve button.
- `/reservations` — the caller's own, newest first, with status, quantity,
  countdown for pending ones, and cancel / confirm buttons.
- Confirm shows the credits taken and the new balance; a `409` for insufficient
  credits reads as the plain sentence it is.
- After any reservation action, refetch both the list and the balance.

**Done when:** you can hold two tickets, watch the availability drop, cancel one,
watch it come back, and confirm the other.

### Slice 4 — The venue

Visible only to `ORGANIZER` and `ADMIN`.

- `/venue` — the organizer's own events, drafts included, from
  `GET /organizations/:organizationId/events` using the id on the session user.
- Create an event, edit it, add and edit ticket types.
- Publish, with the `409` for "no ticket types yet" explained in plain words.
- The capacity `400` ("cannot reduce below N already reserved") shown next to the
  field, not as a toast.

**Done when:** an organizer takes an event from nothing to published and sees it
appear on the public list.

### Slice 5 — Admin

- Create an organization, rename it.
- Promote a user to organizer by id.
- Grant credits to a user by id.

Keep it plain. These are operator screens, not product.

**Done when:** a fresh database can be driven from empty to a published event
with a paying customer, entirely through the UI.

### Slice 6 — Make it hold up

- One error boundary, one consistent "something went wrong".
- A single place that turns an `ApiError` into a sentence, so `409`s read as
  outcomes and `500`s read as faults.
- Handle `429` with the retry-after hint.
- Disable submit buttons while a request is in flight, and make every mutation
  idempotent from the user's point of view — a double click must not reserve
  twice.
- Keyboard focus and labels on every form control.

---

## Suggested shape

Not binding, but start here rather than inventing a structure:

```
src/
  api/
    client.ts        fetch wrapper, ApiError, the refresh interceptor
    types.ts         the response interfaces above, hand-written
    events.ts        one function per endpoint group
    reservations.ts
    organizations.ts
  auth/
    AuthContext.tsx
    RequireAuth.tsx
  hooks/
    useAsync.ts      loading / error / data, with abort on unmount
  pages/
  components/
```

Keep the response types hand-written and in one file. There is no code
generation here, and the shapes above are the whole contract.

---

## How to work

1. Say what you are about to build and why, in a few lines.
2. Build the slice.
3. Run `npm run build` (which type-checks) and `npm run lint`. Both must be
   clean before you call a slice done.
4. Run the app and check it in the browser. Report what you actually saw — if
   something is broken, say so with the error rather than describing the happy
   path.
5. Stop and let the owner look before starting the next slice.

When you hit something the backend does not support, or a rule that is not
written down here, **stop and ask**. Do not guess at business behaviour.
