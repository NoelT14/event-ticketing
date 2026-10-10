# Frontend — slice record

Working document for the client, following `frontend/FRONTEND_PROMPT.md`. Reasoning lives here,
not in source comments.

## Slice 0 — The spine (2026-10-04)

**Built:** `react-router` 8 data router with a layout route; `src/api/client.ts` extended to
`apiGet`/`apiPost`/`apiPatch` with bearer token, error envelope and `AbortSignal`; the single-flight
refresh; `AuthProvider` with `restoring | authenticated | anonymous`; `RequireAuth` and
`RequireRole`; placeholder pages for every route; a minimal working login so the session can be
exercised (slice 2 finishes it). The throwaway health page (`App.tsx`, `App.css`) is removed.

### Why it is shaped this way

- **Token in a module variable.** `localStorage` is readable by any script that lands on the page.
  The cost is that a reload loses it, which is why startup calls `POST /auth/refresh`.
- **Single-flight refresh.** The backend rotates the refresh token on every use and treats a
  replayed one as theft, revoking the whole family. N parallel 401s must cause exactly one refresh;
  every caller awaits the same promise, then retries **once**. A second 401 signs out.
- **"Someone already refreshed" check.** A request sent with token A may get its 401 after another
  caller has already swapped in token B. It retries with B instead of refreshing again.
- **Web Locks (`navigator.locks`).** Built into the browser, no dependency. They extend
  single-flight across tabs, because two tabs reloading together would otherwise both present the
  same cookie. Serialised, the second tab sends the cookie the first one just received.
- **Refresh is never aborted.** Aborting after the server has rotated the token could lose the new
  cookie, so refresh ignores `AbortSignal`.
- **Restore runs once per page load** (module-level promise). StrictMode mounts effects twice in
  development, and two restores would be two refreshes, the exact bug above.
- **`retryOnUnauthorized: false` on login/register/logout.** A 401 from login means "wrong
  password", not "token expired"; refreshing there would be wrong.
- **`RequireRole` renders Not found, not Forbidden**, mirroring the server's 404-not-403 rule. It
  is a convenience; the API is the control.
- **Data router (`createBrowserRouter`)** rather than `<BrowserRouter>`, so slice 6 can use a
  route-level `errorElement`. No loaders are used; fetching stays in hand-written hooks.
- **No proactive refresh timer** on `expiresIn`. The reactive 401 path already covers expiry, and
  one code path is easier to trust than two.

### Verified

- `npm run build` and `npm run lint`: clean.
- Every route (`/`, `/events/:id`, `/login`, `/reservations`, `/venue`, `/admin`, unknown) serves
  the app through Vite; `/api/v1/health` reaches the backend through the proxy.
- The real `client.ts`, run in Node against the live API through the proxy:
  1. login stores a token;
  2. with a garbage token, **five parallel requests → five successes, one refresh call**, no
     sign-out;
  3. a follow-up request needs no further refresh;
  4. replaying a rotated refresh token returns null, and the server revokes the session;
  5. after that, a 401 fires `sessionLost` once and clears the token.
- In headless Chrome (see "How slices 1–6 were verified"): a hard reload keeps the session with
  **exactly one** refresh call despite StrictMode, the login form never mounts during restore, and
  login returns to the page that asked for it.

## Slices 1–6 (2026-10-04)

Built in one pass at the owner's request. Each slice still ends in something clickable.

### Backend gaps found (worked around on the client, backend untouched)

Verified by reading the controllers. Each one is a candidate backend change, not something to
paper over silently:

1. **No organizer read of a draft's ticket types.** `GET /events/:id` returns published events
   only, and there is no `GET /events/:id/ticket-types`. The venue page shows the draft tiers this
   tab created or edited (`venue/venue-data.ts`) and says so on screen. After publishing, the full
   list comes from the public endpoint.
2. **No organizer read of a single event.** The venue event page finds it by paging
   `GET /organizations/:id/events` (50 per page, capped at 20 pages).
3. **No `GET /ticket-types/:id`.** A reservation carries only `ticketTypeId`. Names are remembered
   from event pages seen in this tab (`api/ticket-labels.ts`); after a reload the id is shown.
4. **No user lookup.** Admin forms take raw user ids, so each user's id is shown on
   My reservations.
5. Some rules arrive as a plain 400/409 **without `details[]`** (`endsAt must be after startsAt`,
   the capacity rule, a duplicate tier name). The only way to place them next to a field is to
   match the message text. That is brittle by nature; a `details[]` entry from the server would
   remove it.

### Decisions worth knowing

- **`useAsync(key, load)`**, keyed by a string rather than a dependency array. A reload keeps the
  old data on screen; a new key never shows the previous resource under the new URL. It uses
  React 19.2's `useEffectEvent` so the latest `load` is called without re-running the effect; the
  first version (spread deps, ref written during render, setState in effect) was rejected by
  oxlint for good reasons.
- **`useAction`** guards mutations with a ref, not state: two clicks in the same frame both see
  `busy === false` before React re-renders. Verified: a scripted double click sent one request.
- **`describeError`** (`api/errors.ts`) is the one place an error becomes a sentence. 409s read as
  outcomes, 5xx as "our side", 429 uses `Retry-After` (parsed in the client), and a response with
  no envelope (proxy up, backend down) still becomes an `ApiError`.
- **Login shows the server's 401 message verbatim**, never a more specific one: being specific
  there is account enumeration.
- **Login redirect accepts only same-app paths** (`/x`, not `//host`), so a crafted link cannot
  bounce a user off-site after sign-in.
- **Availability and balance are advisory.** The reserve button is never disabled by the count;
  after any reservation attempt (success or 409) the event is refetched. After any reservation
  action both the list and `/auth/me` are refetched, and the confirm message shows the balance the
  server returned, not one computed locally.
- **The countdown decides nothing.** At zero it refetches; status is whatever the server says.
- **Admins act on an organization via `?org=`** on the venue screens, because an admin belongs to
  none. The server's `canReach` is the control; the query string only selects.
- **datetime-local** inputs are local time with no zone; they are converted to an ISO instant
  before sending, and back for editing.
- **One error boundary**, on a pathless route under the layout, so the header survives a crash.

### How slices 1–6 were verified

- `npm run build` and `npm run lint`: clean.
- A scratch script (not committed) drives **headless Chrome over the DevTools protocol**, with no
  dependencies, against the live backend. It ran **44 checks, 44 passed, twice in a row**,
  covering every slice's "done when":
  - signed out: list, "not available" for unknown and malformed ids, redirect to login, Not found;
  - register field errors from `details[]`, duplicate email, wrong password message, redirect
    back, reload with one refresh and no flash, logout survives reload;
  - USER gets Not found on `/admin` and `/venue`;
  - admin: create, duplicate name 409, look up and rename, promote, malformed id 400;
  - organizer: date-order error beside the field, draft, publish-without-tiers explained, add
    tier, duplicate tier name beside the field, edit, publish, appears publicly;
  - customer: reserve 2 then 1 (availability drops), 409 on over-asking, server-side quantity
    error, list newest first with countdown, cancel (tickets return), confirm (50 credits taken,
    balance shown), double click sends one request, button live at 0 left, not-enough-credits
    sentence;
  - capacity below sold shows the server's number beside the field;
  - admin grants credits, customer then pays;
  - every admin control has a label; **no console errors or uncaught exceptions** in the run.
- Not covered: 429 (the backend has no limiter yet), the cross-tab Web Lock (single tab only),
  and keyboard-only navigation beyond labels and focus outlines.

## UI pass (2026-10-04)

The owner asked for a professional look, which lifts the "frontend stays thin" default for this
pass. **Still no dependencies:** plain CSS and hand-drawn inline SVG icons.

### What changed

- **Design tokens** in `src/styles/tokens.css`: color, radius, shadow and focus ring, with a full
  dark palette under `prefers-color-scheme`. `base.css`, `components.css` and `layout.css` build on
  them. The old `index.css` is gone.
- **Components:** `Icon`, `EventCover` (a stable gradient per event id, because events have no
  image field), `DateTile`, `AvailabilityMeter`, `PageHeader`, `EmptyState`, `StatusPage`,
  `CopyButton`, skeleton loaders, and `Alert` replacing the plain outcome text.
- **Pages:** sticky header with nav pills, credits chip and avatar; a hero and event card grid; an
  event page with banner, details and a ticket panel (meter, quantity stepper); centered auth
  cards; reservation rows with status badges and a countdown chip; a venue dashboard; an admin
  panel grid. Every page sets its `<title>` (React 19 hoists it).
- **Accessibility:** skip link, visible focus rings, `prefers-reduced-motion`, labelled steppers,
  errors wired with `aria-describedby`.

### Behaviour changes worth knowing

- **Sign-out bug fixed.** Signing out from a guarded page dropped the session first, so
  `RequireAuth` redirected to `/login?from=…` and the user **ended on `/login`**, not home. It now
  navigates home first, then drops the session. A regression check was added and shown to fail on
  the old order.
- **Reservation names survive a reload.** The ticket-type name cache (gap 3 above) and the draft
  tier cache (gap 1) moved to `sessionStorage` via `src/session-cache.ts`. It holds display data
  only, never tokens, and **is cleared on sign-out** so the next account in the tab starts clean.
- **An expired hold that is still `PENDING`** now reads "Hold time is over" rather than implying
  the client is checking. The server still decides, and backend Phase 6 sweeps these.

### Verified

- Build and lint clean (0 warnings).
- The headless-Chrome suite: **45/45, twice** (44 earlier checks plus the sign-out regression).
- Screenshots of every main page at 1280px and 390px, light and dark, reviewed by eye. They found
  and fixed: the event title overlapping its banner (contrast), a multi-day time range rendering
  as numeric dates, and stretched tier cards.
