# Phase 11: Nginx, reverse proxy and HTTPS

Status: **plan approved 2026-11-22; slices 1 and 2 done (2026-11-22).** Slices 3 to 5 are still the
plan.

Goal: one public entry point. Nginx serves the frontend's `dist`, proxies `/api` to two API
replicas, ends TLS, sets the security headers, and hands the API a client address it can trust,
so the rate limiter keys on the client rather than on Nginx.

```
Browser
  ↓ https://localhost:8443  (http://localhost:8081 only redirects)
Nginx  (static frontend + reverse proxy, TLS ends here)
  ↓ http://api:3000, 2 replicas, round robin
NestJS API ×2  ─┐
NestJS worker  ─┴→ PostgreSQL / Redis / Kafka   (none of them published)
```

## 1. Concepts, as this project meets them

- **Reverse proxy.** One public entry point serves the static files itself and forwards `/api/...`
  to the API. The browser sees one origin, so there is still no CORS.
- **Upstream.** The group of API containers Nginx spreads requests across.
- **Forwarded headers.** Behind a proxy the API's socket peer is Nginx. Nginx passes the client in
  `X-Forwarded-For` and the scheme in `X-Forwarded-Proto`. The API may believe them only from the
  proxy we run; otherwise anyone can write `X-Forwarded-For: 1.2.3.4` and choose their own
  rate-limit bucket.
- **TLS termination.** HTTPS ends at Nginx; the hop to the API is plain HTTP inside the private
  Docker network.
- **Backends are not exposed.** Only Nginx publishes ports. API, Postgres, Redis and Kafka are
  reachable only inside the network.
- **What lets the API run twice.** It holds no state of its own: JWTs are stateless, refresh tokens
  live in Postgres, cache and rate-limit counters in Redis. Since Phase 10 the replicas run no
  consumers or schedules; the worker does.
- **Connection budget.** Every process holds its own pool: 2 API replicas and 1 worker are
  3 × `DB_POOL_MAX` (10), 30 of Postgres's default 100.
- **Replicas on one VM show the mechanics but add no availability.** The VM, Docker and Postgres
  remain single points of failure.

## 2. Found before planning

| Area | Finding |
|---|---|
| Rate limiter | `@nestjs/throttler` 6.7.1 keys on `normalizeIp(req.ip)`. `req.ip` follows Express's `trust proxy`, so trusting Nginx is enough to key on the client |
| `proxy-addr` | 2.0.7, the library behind `trust proxy`, has a critical advisory: "IP spoofing via IPv4-mapped IPv6 trust subnet" (GHSA-jqcg-44mw-7w3h). Fixed in 2.0.8, published 2026-09-15 |
| Other production advisories | `body-parser` high (fixed 2.4.0), `multer` high (fixed 2.5.0), `qs` moderate (fixed 6.17.1); all non-breaking per `npm audit`, all published more than two weeks ago |
| Frontend routing | `createBrowserRouter`: Nginx must answer client-side routes such as `/events/:id` with `index.html` |
| Cookie | The refresh cookie is already `HttpOnly`, `Secure`, `SameSite=Strict`, path `/api/v1/auth` |
| Links in email | Built from `FRONTEND_URL`, which in container mode must point at the edge |
| Tools | `openssl` 3.2.1 ships with Git Bash |
| Not yet verified | The Nginx image's port 8080, `/tmp` paths and support for the upstream `resolve` parameter; checked with `nginx -t` at the start of slice 2 |

## 3. Decisions (approved 2026-11-22)

- **N1. Fix the production advisories before trusting any proxy** (`npm audit fix` in `backend/`),
  and fold in two Phase 10 leftovers: the `vite` dev-server advisories and the Kafka `clientId`.
- **N2. `nginxinc/nginx-unprivileged:1.30.6-alpine`** (stable line, 2026-10-19): runs as a non-root
  user on 8080/8443. Alpine is fine here: no application code, no collation. Rejected: the official
  `nginx` image, whose master process runs as root.
- **N3. The edge is a new `web` stage of the frontend image:** configuration and `dist` baked in,
  the certificate mounted at runtime. Rejected: a separate `nginx/` image, which splits the static
  files from their server.
- **N4. The API loses its host port.** Only Nginx publishes, on `127.0.0.1:8081` and `:8443` (host
  8080 is taken by another web server on this machine; Nginx listens on 8080 inside).
  Replicas could not share one host port anyway.
- **N5. Trust exactly our proxy.** A fixed subnet `172.30.10.0/24`, Nginx at `172.30.10.10`, and an
  optional `TRUST_PROXY` (unset means trust nobody, as today) applied in `configureApp`. Nginx
  overwrites `X-Forwarded-For` with its peer, never appends. Rejected: Express's `uniquelocal`
  preset, which trusts every private address, Docker's gateway included, so a host client could
  spoof the header if the API were ever published again.
- **N6. HTTPS locally with a self-signed certificate** from an `openssl` script, gitignored, mounted
  read-only; HTTP redirects to HTTPS; TLS 1.2 and 1.3 only. **No HSTS on localhost:** HSTS covers
  the host name on every port, so it would force `http://localhost:5173` to HTTPS for a year. It
  comes in Phase 12 with a real domain. Rejected: mkcert (installs a root CA on Windows) and Let's
  Encrypt (needs a public domain).
- **N7. Body limit at the edge `1m`, a coarse guard.** The API keeps its exact 100kb and its JSON
  error envelope; `100k` in Nginx would answer with Nginx's HTML 413 instead.
- **N8. Security headers at the edge from one snippet included in every `location`,** because a
  `location` with its own `add_header` drops the server's. CSP self-only. gzip for static files
  only: compressing API responses that mix secrets with user input invites BREACH.
- **N9. Two API replicas with `deploy.replicas: 2`.** The upstream uses `zone` and `resolve` with
  Docker's DNS so a restarted replica's new address is picked up; `proxy_next_upstream` retries
  only idempotent requests; the upstream address goes to the access log, never into a response
  header.
- **N10. `FRONTEND_URL` in Compose points at the edge;** the development `.env` is unchanged.

## 4. Slices

Each slice ends in something runnable and is recorded here once verified.

### Slice 1: dependency fixes. Done (2026-11-22).

Changed:
- `backend/package-lock.json`: `proxy-addr` 2.0.7 to 2.0.8, `body-parser` 2.3.0 to 2.4.0, `qs`
  6.15.3 to 6.17.1, all within the ranges `express` 5.2.1 declares (`^2.0.7`, `^2.2.1`, `^6.14.0`).
  Nothing else moved.
- `frontend/package.json` and lockfile: `vite` 8.2.2 to 8.2.4, `source-map-js` 1.2.1 to 1.2.2.
- `backend/src/config/kafka.config.ts`: `clientId` is `event-ticketing-worker`.

Departures from the plan, and why:
- **`npm audit fix` crashed** inside npm (`Cannot read properties of null (reading 'edgesOut')`)
  and changed nothing. The three packages were updated by name with `npm update`.
- **`multer` stays on 2.2.0.** `@nestjs/platform-express` 12.0.1 pins it exactly (and `express`
  5.2.1), so fixing it means upgrading the Nest packages; `npm audit fix` would have taken
  `@nestjs/platform-express` 12.6.0, two days old. No route accepts uploads, so multer is never
  mounted and its advisories cannot be reached. The Nest upgrade is left as its own step.
- **Versions at least two weeks old, enforced by npm.** `vite` 8.2.4 (2026-10-06) is the newest 8.2
  release past two weeks; 8.2.6 was 13 days old. A plain `npm update source-map-js` would take
  1.2.4, three days old, so it ran with `before=2026-11-08` and took 1.2.2 (2026-09-30).

Verified:
- `npm audit` for the backend's production dependencies reports only `multer` (through
  `@nestjs/platform-express`); the frontend reports 0 vulnerabilities.
- Typecheck, lint, 102 unit tests and the build in the backend; lint and build in the frontend; the
  e2e suite, 27 files and 373 of 373 in 530 s.
- The backend image (346 MB) holds the three new versions and loads both native modules; the
  frontend image's `dist` is byte-identical to a host build with `vite` 8.2.4.

Found for later:
- `database.module.ts` names every connection `event-ticketing-api`, worker included, so
  `pg_stat_activity` cannot tell the processes apart. Slice 5 counts the pools there; a fix is
  proposed then.

### Slice 2: Nginx edge over HTTP. Done (2026-11-22).

Built: `frontend/nginx/default.conf`; a `web` stage at the end of `frontend/Dockerfile`, so a plain
build produces the edge and `dist` stays exportable by target; `!nginx` in `frontend/.dockerignore`;
and in `compose.yaml` the `web` service, the API's host port removed, `FRONTEND_URL` pointing at
the edge, and `web` in the header's down command.

What each part of the configuration is for:
- **`upstream` with `zone` and `resolve`, plus `resolver 127.0.0.11`.** Nginx normally resolves
  `api` once at start; with these it keeps re-resolving through Docker's DNS, so slice 5's replicas
  and any restarted container are followed. `keepalive` reuses connections to the API, which needs
  `proxy_http_version 1.1` and an empty `Connection` header.
- **`proxy_pass http://api` with no path**, so `/api/v1/...` reaches the API unchanged.
- **`X-Forwarded-For $remote_addr`** overwrites rather than appends, so a client cannot plant an
  address. The API does not trust the header until slice 3.
- **`try_files $uri /index.html`** for the client-side routes of `createBrowserRouter`; `/assets/`
  has its own `try_files $uri =404`, so a missing asset is a 404, not a page.
- **Caching:** hashed `/assets/*` for a year, `immutable`; `index.html` `no-cache`, since it names
  the hashed files.
- **gzip for static files only**, to keep BREACH off API responses.
- **`client_max_body_size 1m`** as a coarse guard; the API keeps its exact 100kb and its envelope.
- **`web` repeats the backend's hardening by hand** (`read_only`, `cap_drop: [ALL]`,
  `no-new-privileges`) and adds a `tmpfs` at `/tmp` for Nginx's pid and temp files. It waits for
  the API's readiness with `depends_on: service_healthy`.

Verified:
- In `nginxinc/nginx-unprivileged:1.30.6-alpine` before writing any file: uid 101, pid and temp
  paths under `/tmp`, `conf.d` included inside `http`, `curl` present; `nginx -t` accepts the
  configuration with `resolve` before any `api` exists, and the container starts with
  `read_only`, a `/tmp` tmpfs, no capabilities and `no-new-privileges`. The image is 60.5 MB.
- `/` answers 200 `text/html` with `no-cache` and `Server: nginx` without a version; `/events/abc`
  answers `index.html`; a hashed asset comes back `immutable` and, when asked, gzip; a missing asset
  is 404.
- `/api/v1/health`, `/api/v1/health/live` and the API's JSON 404 pass through Nginx with the path
  intact; nothing listens on 3001; of the app's services only `web` publishes a port.
- A 2 MB body gets Nginx's HTML 413; a 150 kB body gets the API's JSON 413.
- Through the edge: register 201, login with the refresh cookie on `Path=/api/v1/auth`, refresh by
  cookie 200, a reservation paid `CONFIRMED`, and a reset email whose link starts with
  `http://localhost:8081/reset-password`.
- Headless Chromium loads the app through the edge: the home page lists the events and a deep link
  opens the event with its tiers. The only console errors are the 401 of the silent refresh an
  anonymous visitor makes on load, which the frontend does in development too.
- No backend code changed in this slice, so the e2e suite was not re-run.

Findings:
- **Host port 8080 is held by an Apache (`httpd.exe`) on this machine**, listening on `0.0.0.0`,
  and Docker failed with "access a socket in a way forbidden by its access permissions". The edge
  publishes on host 8081 instead; Nginx still listens on 8080 inside, and `FRONTEND_URL` follows
  the host port. Windows' reserved port ranges were checked and do not include it.
- **Docker's embedded DNS exists only on user-defined networks.** A test container on the default
  bridge logged `recv() failed ... resolver: 127.0.0.11`; Compose's network is user-defined.
- **A path built in Git Bash and placed inside a Node string is not converted** (`C:\c\Users\...`);
  `cygpath -m` gives the form Node accepts.

### Slice 3: trusted forwarded headers, limiter on the client address

`backend/src/config/app.config.ts`, a new field:

```ts
  // Unset: X-Forwarded-For is ignored. Otherwise the proxy's address, subnet or Express preset.
  trustProxy: process.env.TRUST_PROXY?.trim() ?? '',
```

`backend/src/config/env.validation.ts` (imports `IsOptional`, `Matches`):

```ts
const TRUST_PROXY_ENTRY = String.raw`(loopback|linklocal|uniquelocal|\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?)`;
export const TRUST_PROXY_PATTERN = new RegExp(`^${TRUST_PROXY_ENTRY}(\\s*,\\s*${TRUST_PROXY_ENTRY})*$`);

  // Optional: who may set X-Forwarded-For. Never `true` or a hop count.
  @IsOptional()
  @Matches(TRUST_PROXY_PATTERN)
  TRUST_PROXY?: string;
```

`backend/src/app.setup.ts`, at the top of `configureApp` (imports `ConfigType`, `appConfig`):

```ts
  const { trustProxy } = app.get<ConfigType<typeof appConfig>>(appConfig.KEY);
  // Only the proxy we run may set X-Forwarded-For; req.ip, and so the rate limiter, follow it.
  if (trustProxy !== '') {
    app.set('trust proxy', trustProxy);
  }
```

`backend/test/create-test-app.ts`: an option `trustProxy?: string`, overridden like the Kafka
namespace:

```ts
  builder.overrideProvider(appConfig.KEY).useFactory({
    factory: () => ({ ...appConfig(), trustProxy: options.trustProxy ?? '' }),
  });
```

`backend/test/forwarded-for.e2e-spec.ts` (new). It reads the throttler's `X-RateLimit-Remaining`
header; TEST-NET addresses keep the cases out of each other's buckets:

```ts
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createTestApp } from './create-test-app.js';

async function remaining(app: NestExpressApplication, forwardedFor: string): Promise<number> {
  const response = await request(app.getHttpServer())
    .get('/api/v1/events')
    .set('X-Forwarded-For', forwardedFor)
    .expect(200);
  return Number(response.headers['x-ratelimit-remaining']);
}

describe('X-Forwarded-For and the rate limiter (e2e)', () => {
  describe('with no trusted proxy, as in development', () => {
    let app: NestExpressApplication;
    beforeAll(async () => { app = await createTestApp({ rateLimit: true }); });
    afterAll(async () => { await app.close(); });

    it('ignores the header: two forwarded addresses share the socket bucket', async () => {
      const first = await remaining(app, '203.0.113.1');
      expect(await remaining(app, '203.0.113.2')).toBe(first - 1);
    });
  });

  describe('behind a trusted proxy', () => {
    let app: NestExpressApplication;
    beforeAll(async () => { app = await createTestApp({ rateLimit: true, trustProxy: 'loopback' }); });
    afterAll(async () => { await app.close(); });

    it('gives each forwarded client its own bucket', async () => {
      const a = await remaining(app, '203.0.113.11');
      expect(await remaining(app, '203.0.113.12')).toBe(a);
    });

    it('never keys on an address the client wrote itself', async () => {
      const real = await remaining(app, '203.0.113.21');
      expect(await remaining(app, '198.51.100.7, 203.0.113.21')).toBe(real - 1);
    });
  });
});
```

`env.validation.spec.ts`: accepts `172.30.10.10`, `172.30.10.0/24` and `loopback`; rejects `true`,
`1`, `*` and an empty value.

`compose.yaml`:

```yaml
# at the end, beside volumes:
networks:
  default:
    ipam:
      config:
        - subnet: 172.30.10.0/24

# in web:
    networks:
      default:
        ipv4_address: 172.30.10.10

# in api, replacing `environment: *backend-env`:
    environment:
      <<: *backend-env
      TRUST_PROXY: 172.30.10.10
```

`.env.example`: a commented `# TRUST_PROXY=` with one line of explanation; development stays unset.

Verify: the new tests seen failing first (`trust proxy` removed from `configureApp`; trust set to
`true` for the leftmost-address case). In containers, a request from the host and one from a
throwaway container on the Compose network land in separate buckets, and a spoofed
`X-Forwarded-For` from the host changes nothing, because Nginx overwrote it.

### Slice 4: HTTPS and security headers

`frontend/nginx/generate-dev-cert.sh` (new; run once from Git Bash):

```bash
#!/usr/bin/env bash
# Self-signed certificate for https://localhost in development. The output is gitignored.
set -euo pipefail
# Git Bash would rewrite "/CN=localhost" into a Windows path.
export MSYS_NO_PATHCONV=1
cd "$(dirname "$0")"
mkdir -p certs
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 365 \
  -keyout certs/dev.key -out certs/dev.crt -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"
```

`frontend/nginx/security-headers.conf` (new):

```nginx
# Included in every location: a location with its own add_header drops the server's.
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "DENY" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;
add_header Cross-Origin-Opener-Policy "same-origin" always;
add_header Content-Security-Policy "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'" always;
# No Strict-Transport-Security on localhost: it would force HTTPS on every localhost port (Phase 12).
```

`default.conf`: the single `server` becomes two:

```nginx
server {
    listen 8080;
    server_name localhost;
    # A fixed target, not $host: the redirect never goes where a client's Host header says.
    return 301 https://localhost:8443$request_uri;
}

server {
    listen 8443 ssl;
    http2 on;
    server_name localhost;
    root /usr/share/nginx/html;

    ssl_certificate /etc/nginx/certs/dev.crt;
    ssl_certificate_key /etc/nginx/certs/dev.key;
    ssl_protocols TLSv1.2 TLSv1.3;

    client_max_body_size 1m;

    # the three locations of slice 2, each with:
    #     include /etc/nginx/snippets/security-headers.conf;
}
```

`frontend/Dockerfile`: `COPY nginx/security-headers.conf /etc/nginx/snippets/security-headers.conf`.
`frontend/.dockerignore`: add `nginx/certs`. Root `.gitignore`: add `frontend/nginx/certs/`.
`compose.yaml`: in `web`, the port `"127.0.0.1:8443:8443"` and the volume
`./frontend/nginx/certs:/etc/nginx/certs:ro`; in `x-backend-env`,
`FRONTEND_URL: "https://localhost:8443"`.

Verify: HTTP answers 301 to HTTPS; `openssl s_client` connects with TLS 1.3 and is refused with
TLS 1.1; the headers are present and HSTS absent; login over HTTPS sets the `Secure` cookie and
refresh works; a headless browser (the Playwright in `frontend/`) loads the page with no CSP
violation in the console.

### Slice 5: two API replicas

`compose.yaml`, in `api`:

```yaml
    # Two replicas show load balancing; on one VM they add no availability.
    deploy:
      replicas: 2
```

`default.conf`:

```nginx
# beside the upstream:
log_format upstream '$remote_addr "$request" $status upstream=$upstream_addr $request_time';

# in the 8443 server:
    access_log /dev/stdout upstream;

# in location /api/:
        # Only idempotent requests move to the other replica; Nginx never resends a POST by default.
        proxy_next_upstream error timeout http_502 http_503;
        proxy_next_upstream_tries 2;
```

Verify: the access log alternates between two upstream addresses; with one replica stopped, GETs
keep working and it rejoins after a restart; the `auth` limit (10 a minute) holds across both
replicas, since the counter is in Redis; a login served by one replica refreshes on the other;
`pg_stat_activity` shows the three pools.

### Close

`CLAUDE.md` (environment rules, phase status), `README.md` (the edge URL, the certificate script,
Vite no longer targeting the API container), `PROJECT_SPEC.md`, and this doc trimmed to code only.

## 5. Risks

- A fixed subnet needs one `docker compose down` to recreate the network, and `172.30.10.0/24`
  could collide with another project's network; `docker network inspect` first.
- Locally every browser on the host arrives from Docker's gateway and shares one bucket; per-client
  keying is shown from a container on the network. On a Linux VPS (Phase 12), Docker's userland
  proxy can hide client addresses the same way; check it there.
- The browser warns about the self-signed certificate once; after accepting it the origin is
  secure and `Secure` cookies work.
- The CSP may block something in the UI; the headless-browser check in slice 4 exists for it.
- A POST in flight on a replica that dies fails once. That is correct: retrying it could create a
  second reservation.
- `API_TARGET=http://localhost:3001` no longer works once the API has no host port; development on
  the host and the browser tests are unaffected.
