# Phase 11: Nginx, reverse proxy and HTTPS

The code of every file the phase touched, as it is in source (2026-11-23). The lockfiles are left
out: in `backend/`, `proxy-addr` 2.0.8, `body-parser` 2.4.0 and `qs` 6.17.1; in `frontend/`,
`vite` 8.2.4 and `source-map-js` 1.2.2. The version with the reasoning, findings and broken-code
proofs is `git show 7904b1e:backend/docs/PHASE_11.md`.

## 1. `compose.yaml`

```yaml
# Development infrastructure, plus the backend image under the "app" profile (Phase 10).
# `docker compose up -d` starts infrastructure only; development still runs on the host.
# Run `docker compose down web api worker migrate seed-admin` before `docker compose down`: a plain down skips profiled services but removes their network.
name: event-ticketing

# Shared by every service run from the backend image.
x-backend: &backend
  profiles: ["app"]
  build: ./backend
  image: event-ticketing-backend
  read_only: true
  cap_drop:
    - ALL
  security_opt:
    - no-new-privileges:true

# Every variable the backend validates at boot; both processes share one validation for now. NODE_ENV comes from the image.
x-backend-env:
  &backend-env # Inside the Compose network: service names and container ports.
  PORT: "3000"
  POSTGRES_HOST: postgres
  POSTGRES_PORT: "5432"
  REDIS_HOST: redis
  REDIS_PORT: "6379"
  KAFKA_BROKERS: kafka:29092
  SMTP_HOST: mailpit
  SMTP_PORT: "1025"
  # From the root .env.
  POSTGRES_USER: ${POSTGRES_USER}
  POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
  POSTGRES_DB: ${POSTGRES_DB}
  DB_POOL_MAX: ${DB_POOL_MAX}
  DB_LOGGING: ${DB_LOGGING}
  JWT_SECRET: ${JWT_SECRET}
  JWT_ACCESS_TTL_SECONDS: ${JWT_ACCESS_TTL_SECONDS}
  REFRESH_TOKEN_TTL_DAYS: ${REFRESH_TOKEN_TTL_DAYS}
  STARTING_CREDITS: ${STARTING_CREDITS}
  RESERVATION_TTL_MINUTES: ${RESERVATION_TTL_MINUTES}
  CACHE_TTL_SECONDS: ${CACHE_TTL_SECONDS}
  CACHE_DETAIL_TTL_SECONDS: ${CACHE_DETAIL_TTL_SECONDS}
  CACHE_MISSING_TTL_SECONDS: ${CACHE_MISSING_TTL_SECONDS}
  RATE_LIMIT_WINDOW_SECONDS: ${RATE_LIMIT_WINDOW_SECONDS}
  RATE_LIMIT_MAX: ${RATE_LIMIT_MAX}
  RATE_LIMIT_AUTH_MAX: ${RATE_LIMIT_AUTH_MAX}
  MAIL_FROM: ${MAIL_FROM}
  # Links in emails point at the edge; the dev .env keeps the Vite address.
  FRONTEND_URL: "https://localhost:8443"
  PASSWORD_RESET_TTL_MINUTES: ${PASSWORD_RESET_TTL_MINUTES}

services:
  postgres:
    # Pinned major version. A major bump changes the on-disk format and the
    # named volume below would refuse to start. Debian-based, not Alpine:
    # glibc collation must match what production will use, because collation
    # decides index ordering and ORDER BY results.
    image: postgres:17
    container_name: event-ticketing-postgres
    restart: unless-stopped
    environment:
      POSTGRES_USER: ${POSTGRES_USER}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: ${POSTGRES_DB}
    ports:
      # Bound to loopback. Without the 127.0.0.1 prefix Docker publishes on
      # 0.0.0.0 and the database is reachable from the whole local network.
      - "127.0.0.1:${POSTGRES_PORT}:5432"
    volumes:
      # Named volume, not a bind mount: bind-mounting the Postgres data
      # directory on Windows causes permission and fsync failures.
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      # $$ escapes the $ so the container's shell expands it, not Compose.
      test: ["CMD-SHELL", "pg_isready -U $${POSTGRES_USER} -d $${POSTGRES_DB}"]
      interval: 5s
      timeout: 5s
      retries: 10
      start_period: 10s

  redis:
    image: redis:8-alpine
    container_name: event-ticketing-redis
    restart: unless-stopped
    command: >
      redis-server
      --maxmemory 256mb
      --maxmemory-policy noeviction
      --appendonly yes

    ports:
      - "127.0.0.1:${REDIS_PORT}:6379"
    volumes:
      - redis_data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 3s
      retries: 10

  kafka:
    # KRaft: the broker is its own controller, no ZooKeeper. Built for amd64 and arm64.
    image: apache/kafka:4.3.2
    container_name: event-ticketing-kafka
    restart: unless-stopped
    environment:
      KAFKA_NODE_ID: 1
      KAFKA_PROCESS_ROLES: broker,controller
      KAFKA_LISTENERS: HOST://:9092,DOCKER://:29092,CONTROLLER://:9093
      # Each listener advertises the address that works from its own side.
      KAFKA_ADVERTISED_LISTENERS: HOST://127.0.0.1:${KAFKA_PORT},DOCKER://kafka:29092
      KAFKA_CONTROLLER_LISTENER_NAMES: CONTROLLER
      KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: CONTROLLER:PLAINTEXT,HOST:PLAINTEXT,DOCKER:PLAINTEXT
      KAFKA_INTER_BROKER_LISTENER_NAME: DOCKER
      KAFKA_CONTROLLER_QUORUM_VOTERS: 1@localhost:9093
      # One broker, so every internal topic has one replica.
      KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: 1
      KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR: 1
      KAFKA_TRANSACTION_STATE_LOG_MIN_ISR: 1
      KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS: 0
      # The application creates its topics; a typo must not create a new one.
      KAFKA_AUTO_CREATE_TOPICS_ENABLE: "false"
      KAFKA_LOG_DIRS: /var/lib/kafka/data
    ports:
      - "127.0.0.1:${KAFKA_PORT}:9092"
    volumes:
      - kafka_data:/var/lib/kafka/data
    healthcheck:
      test:
        [
          "CMD-SHELL",
          "/opt/kafka/bin/kafka-broker-api-versions.sh --bootstrap-server localhost:9092 > /dev/null 2>&1",
        ]
      interval: 10s
      timeout: 10s
      retries: 10
      start_period: 20s

  mailpit:
    # Catches every email the backend sends and shows it in a web page; nothing leaves the machine.
    image: axllent/mailpit:v1.31.4
    container_name: event-ticketing-mailpit
    restart: unless-stopped
    ports:
      - "127.0.0.1:${SMTP_PORT}:1025"
      - "127.0.0.1:${MAILPIT_UI_PORT}:8025"
    healthcheck:
      test: ["CMD", "/mailpit", "readyz"]
      interval: 10s
      timeout: 5s
      retries: 10

  migrate:
    <<: *backend
    # In both profiles: running seed-admin enables only "seed", and a dependency must exist there too.
    profiles: ["app", "seed"]
    # One-off: applies pending migrations and exits, with the same command as `npm run db:up`.
    command:
      [
        "node",
        "node_modules/knex/bin/cli.js",
        "--knexfile",
        "knexfile.cjs",
        "migrate:latest",
      ]
    depends_on:
      postgres:
        condition: service_healthy
    environment:
      POSTGRES_HOST: postgres
      POSTGRES_PORT: "5432"
      POSTGRES_USER: ${POSTGRES_USER}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: ${POSTGRES_DB}

  api:
    <<: *backend
    # Two replicas show load balancing; on one VM they add no availability.
    deploy:
      replicas: 2
    # HTTP only: it never connects to Kafka or sends mail, so it waits for neither.
    depends_on:
      migrate:
        condition: service_completed_successfully
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy
    environment:
      <<: *backend-env
      # Only Nginx may set X-Forwarded-For.
      TRUST_PROXY: 172.30.10.10

    # Readiness: depends_on, the wait option of `up` and `docker ps` all ask "can it serve?".
    healthcheck:
      test:
        [
          "CMD",
          "node",
          "-e",
          "fetch('http://127.0.0.1:3000/api/v1/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))",
        ]
      interval: 10s
      timeout: 3s
      retries: 3
      start_period: 15s
      start_interval: 1s

  worker:
    <<: *backend
    # No healthcheck: it serves no traffic, and nothing acts on liveness before Phase 12's restart policy.
    command: ["node", "dist/worker.js"]
    depends_on:
      migrate:
        condition: service_completed_successfully
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy
      kafka:
        condition: service_healthy
      mailpit:
        condition: service_healthy
    environment: *backend-env

  web:
    profiles: ["app"]
    build:
      context: ./frontend
      target: web
    image: event-ticketing-web
    depends_on:
      api:
        condition: service_healthy
    ports:
      # Host 8081: another web server on this machine holds 8080. Nginx still listens on 8080 inside.
      - "127.0.0.1:8081:8080"
      - "127.0.0.1:8443:8443"
    read_only: true
    # Nginx writes its pid and temp files here.
    tmpfs:
      - /tmp
    # Mounted, never baked into the image: the private key stays on this machine.
    volumes:
      - ./frontend/nginx/certs:/etc/nginx/certs:ro
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    networks:
      default:
        ipv4_address: 172.30.10.10

  seed-admin:
    <<: *backend
    # Its own profile, so starting the app never re-runs it: `docker compose run --rm seed-admin`.
    profiles: ["seed"]
    command: ["node", "dist/scripts/seed-admin.js"]
    depends_on:
      migrate:
        condition: service_completed_successfully
    environment:
      <<: *backend-env
      ADMIN_EMAIL: ${ADMIN_EMAIL}
      ADMIN_PASSWORD: ${ADMIN_PASSWORD}

volumes:
  postgres_data:
  redis_data:
  kafka_data:

# A fixed subnet so the API can trust exactly one address: the edge's.
networks:
  default:
    ipam:
      config:
        - subnet: 172.30.10.0/24
```

## 2. `frontend/nginx/default.conf`

```nginx
# Docker's DNS, present on Compose networks; re-resolving follows API containers that restart.
resolver 127.0.0.11 valid=10s ipv6=off;

upstream api {
    zone api 64k;
    server api:3000 resolve;
    keepalive 16;
}

# Which replica served each request; logged, never sent to the client.
log_format upstream '$remote_addr "$request" $status upstream=$upstream_addr $request_time';

server_tokens off;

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

    access_log /dev/stdout upstream;

    # A coarse guard; the API enforces its own 100kb limit with the JSON error envelope.
    client_max_body_size 1m;

    location /api/ {
        proxy_pass http://api;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        # Overwritten, never appended: whatever the client sent is dropped at the edge.
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_connect_timeout 2s;
        proxy_read_timeout 30s;
        # Only idempotent requests move to the other replica; Nginx never resends a POST by default.
        proxy_next_upstream error timeout http_502 http_503;
        proxy_next_upstream_tries 2;
        include /etc/nginx/snippets/security-headers.conf;
    }

    # Hashed names change with their content, so they can be cached for a year.
    location /assets/ {
        try_files $uri =404;
        add_header Cache-Control "public, max-age=31536000, immutable";
        gzip on;
        gzip_types text/css application/javascript image/svg+xml;
        include /etc/nginx/snippets/security-headers.conf;
    }

    # Client-side routes get index.html, which must never be cached.
    location / {
        try_files $uri /index.html;
        add_header Cache-Control "no-cache";
        include /etc/nginx/snippets/security-headers.conf;
    }
}
```

## 3. `frontend/nginx/security-headers.conf`

```nginx
# Included in every location: a location with its own add_header drops the server's.
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "DENY" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;
add_header Cross-Origin-Opener-Policy "same-origin" always;
add_header Content-Security-Policy "default-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'" always;
# No Strict-Transport-Security on localhost: it would force HTTPS on every localhost port (Phase 12).
```

## 4. `frontend/nginx/generate-dev-cert.sh`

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

## 5. `frontend/Dockerfile`

```dockerfile
FROM node:24.22.1-trixie-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html tsconfig.json tsconfig.app.json tsconfig.node.json vite.config.ts playwright.config.ts ./
COPY public ./public
COPY e2e ./e2e
COPY src ./src
RUN npm run build

# Only the built files, for exporting with BuildKit's local output.
FROM scratch AS dist
COPY --from=build /app/dist /

# The edge: serves dist and proxies /api. The certificate is mounted at runtime, never baked in.
FROM nginxinc/nginx-unprivileged:1.30.6-alpine AS web
COPY nginx/default.conf /etc/nginx/conf.d/default.conf
COPY nginx/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=build /app/dist /usr/share/nginx/html
```

## 6. `frontend/.dockerignore`

```gitignore
# Allowlist: everything stays out of the build context unless named below.
*
!package.json
!package-lock.json
!index.html
!tsconfig.json
!tsconfig.app.json
!tsconfig.node.json
!vite.config.ts
!nginx
nginx/certs
# tsc -b checks these too, so the image builds exactly as the host does.
!playwright.config.ts
!e2e
!public
!src
```

## 7. `.gitignore`

```gitignore
# Dependencies
node_modules/

# Build output
dist/
build/

# Secrets. .env.example is committed, .env never is.
.env
.env.local
.env.*.local
# Development TLS key and certificate (frontend/nginx/generate-dev-cert.sh).
frontend/nginx/certs/

# Logs
*.log
npm-debug.log*
yarn-error.log*
logs/

# Test output
coverage/
.nyc_output/
test-results/
playwright-report/

# Caches
.vite/
*.tsbuildinfo

# Editor and OS
.DS_Store
Thumbs.db
.idea/
.vscode/*
!.vscode/extensions.json
*.swp
```

## 8. `.env.example`

```ini
# Copy to .env and adjust. .env is gitignored and must never be committed.
# This single file is the source of truth for both Docker Compose and the
# backend, so the database credentials cannot drift between them.

# Postgres. POSTGRES_HOST is used by the backend only; Compose ignores it.
POSTGRES_HOST=localhost
POSTGRES_PORT=5432
POSTGRES_USER=ticketing
POSTGRES_PASSWORD=change_me_locally
POSTGRES_DB=ticketing

# Backend
NODE_ENV=development
PORT=3000
DB_POOL_MAX=10
DB_LOGGING=false
# Who may set X-Forwarded-For: the reverse proxy's address, subnet, or loopback/linklocal/uniquelocal.
# Leave unset when nothing sits in front of the API (development); compose.yaml sets it for the edge.
# TRUST_PROXY=

# Credits granted to every new account at registration. Validated at boot.
STARTING_CREDITS=100

# How long a PENDING reservation holds inventory before Phase 6 expires it.
RESERVATION_TTL_MINUTES=15

# Redis. Cache and job queue share one instance; see PHASE_5.md section 10.
REDIS_HOST=localhost
REDIS_PORT=6379

# Kafka. KAFKA_PORT is used by Compose only; the backend reads KAFKA_BROKERS.
KAFKA_PORT=9092
KAFKA_BROKERS=127.0.0.1:9092

# Mail. Mailpit catches every email in development: http://localhost:8025.
# MAILPIT_UI_PORT is used by Compose only.
SMTP_HOST=127.0.0.1
SMTP_PORT=1025
MAILPIT_UI_PORT=8025
MAIL_FROM=no-reply@event-ticketing.local

# Where links in emails point. Never derived from a request's Host header.
FRONTEND_URL=http://localhost:5173

# How long a password reset link works.
PASSWORD_RESET_TTL_MINUTES=30

# Cache. Short on purpose: the detail page carries live inventory.
CACHE_TTL_SECONDS=30
CACHE_DETAIL_TTL_SECONDS=10
CACHE_MISSING_TTL_SECONDS=10

# Rate limiting.
RATE_LIMIT_WINDOW_SECONDS=60
RATE_LIMIT_MAX=120
RATE_LIMIT_AUTH_MAX=10

# Auth
# Generate with:
#   node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
JWT_SECRET=replace_me_with_a_generated_value_at_least_32_chars
JWT_ACCESS_TTL_SECONDS=900
REFRESH_TOKEN_TTL_DAYS=7

# Seed script only (npm run seed:admin). NOT read by the API, and
# deliberately not validated at boot: the app must not refuse to start
# without credentials it never uses.
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=replace_me_at_least_12_chars
```

## 9. `frontend/package.json`, the devDependencies (`vite` 8.2.2 to 8.2.4)

```json
  "devDependencies": {
    "@playwright/test": "^1.64.0",
    "@types/node": "^24.13.3",
    "@types/react": "^19.2.18",
    "@types/react-dom": "^19.2.4",
    "@vitejs/plugin-react": "^6.1.0",
    "oxlint": "^1.79.0",
    "typescript": "~6.0.2",
    "vite": "^8.2.4"
  }
```

## 10. `backend/src/config/env.validation.ts`

```ts
import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  Min,
  MinLength,
  validateSync,
} from 'class-validator';

const TRUST_PROXY_ENTRY = String.raw`(loopback|linklocal|uniquelocal|\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?)`;
export const TRUST_PROXY_PATTERN = new RegExp(
  `^${TRUST_PROXY_ENTRY}(\\s*,\\s*${TRUST_PROXY_ENTRY})*$`,
);

export enum NodeEnv {
  Development = 'development',
  Test = 'test',
  Production = 'production',
}

/**
 * The shape of every environment variable this application requires.
 *
 * Conversion is explicit on purpose. Environment values are always strings, and
 * class-transformer's implicit conversion is surprising: `Boolean('false')` is
 * `true`, which would silently invert every boolean flag. Numbers use
 * `@Type(() => Number)`, booleans use an explicit `@Transform`.
 */
export class EnvironmentVariables {
  @IsEnum(NodeEnv)
  NODE_ENV: NodeEnv;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number;

  @IsString()
  @IsNotEmpty()
  POSTGRES_HOST: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  POSTGRES_PORT: number;

  @IsString()
  @IsNotEmpty()
  POSTGRES_USER: string;

  @IsString()
  @IsNotEmpty()
  POSTGRES_PASSWORD: string;

  @IsString()
  @IsNotEmpty()
  POSTGRES_DB: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  DB_POOL_MAX: number;

  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  DB_LOGGING: boolean;

  @IsString()
  @MinLength(32)
  JWT_SECRET: string;

  @Type(() => Number)
  @IsInt()
  @Min(60)
  @Max(3600)
  JWT_ACCESS_TTL_SECONDS: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  REFRESH_TOKEN_TTL_DAYS: number;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  STARTING_CREDITS: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1440)
  RESERVATION_TTL_MINUTES: number;

  @IsString()
  @IsNotEmpty()
  REDIS_HOST: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  REDIS_PORT: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3600)
  CACHE_TTL_SECONDS: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3600)
  CACHE_DETAIL_TTL_SECONDS: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3600)
  CACHE_MISSING_TTL_SECONDS: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3600)
  RATE_LIMIT_WINDOW_SECONDS: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  RATE_LIMIT_MAX: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  RATE_LIMIT_AUTH_MAX: number;

  // Comma-separated host:port list.
  @IsString()
  @IsNotEmpty()
  KAFKA_BROKERS: string;

  @IsString()
  @IsNotEmpty()
  SMTP_HOST: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  SMTP_PORT: number;

  @IsEmail()
  MAIL_FROM: string;

  // Links in emails are built from this, never from a request's Host header.
  @IsUrl({
    protocols: ['http', 'https'],
    require_protocol: true,
    require_tld: false,
  })
  FRONTEND_URL: string;

  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(120)
  PASSWORD_RESET_TTL_MINUTES: number;

  // Optional: who may set X-Forwarded-For. An address, a subnet or a preset; never `true` or a hop count.
  @IsOptional()
  @Matches(TRUST_PROXY_PATTERN)
  TRUST_PROXY?: string;
}

/**
 * Runs at boot, before anything else is constructed. Failing here is the point:
 * a missing or malformed variable should stop the process immediately, not
 * surface later as a confusing runtime error on the first request that needs it.
 */
export function validateEnv(
  raw: Record<string, unknown>,
): EnvironmentVariables {
  const parsed = plainToInstance(EnvironmentVariables, raw);
  const errors = validateSync(parsed, { skipMissingProperties: false });

  if (errors.length > 0) {
    const report = errors
      .map((error) => {
        const constraints = Object.values(error.constraints ?? {}).join('; ');
        return `  ${error.property}: ${constraints}`;
      })
      .join('\n');

    throw new Error(`Invalid environment configuration:\n${report}`);
  }

  return parsed;
}
```

## 11. `backend/src/config/app.config.ts`

```ts
import { registerAs } from '@nestjs/config';
import { NodeEnv } from './env.validation.js';
import { requiredEnv } from './required-env.js';

/**
 * Application-level settings, namespaced so feature modules inject a typed
 * slice (`ConfigType<typeof appConfig>`) instead of reaching for raw variable
 * names. Renaming an environment variable then touches one file.
 */
export const appConfig = registerAs('app', () => ({
  nodeEnv: requiredEnv('NODE_ENV') as NodeEnv,
  port: Number(requiredEnv('PORT')),
  isProduction: requiredEnv('NODE_ENV') === NodeEnv.Production,
  startingCredits: Number(requiredEnv('STARTING_CREDITS')),
  reservationTtlMinutes: Number(requiredEnv('RESERVATION_TTL_MINUTES')),
  // Unset: X-Forwarded-For is ignored and req.ip is the socket address, as in development.
  trustProxy: process.env.TRUST_PROXY ?? '',
}));
```

## 12. `backend/src/app.setup.ts`

```ts
import cookieParser from 'cookie-parser';
import type { ConfigType } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { appConfig } from './config/app.config.js';

// Leading slash required: Nest passes this straight to Express's use() when it
// mounts the not-found router, and Express 5 will not match a mount path
// without one.
export const API_PREFIX = '/api/v1';
export const MAX_BODY_SIZE = '100kb';

// Shared by main.ts and the e2e tests, so tests exercise the real config.
// The global pipe and filter are not here: they are DI providers in AppModule.
export function configureApp(app: NestExpressApplication): void {
  const { trustProxy } = app.get<ConfigType<typeof appConfig>>(appConfig.KEY);
  // Only the proxy we run may set X-Forwarded-For; req.ip, and so the rate limiter, follow it.
  if (trustProxy !== '') {
    app.set('trust proxy', trustProxy);
  }

  app.setGlobalPrefix(API_PREFIX);

  // Same as the Express default, stated so the limit is visible and tunable.
  app.useBodyParser('json', { limit: MAX_BODY_SIZE });
  app.useBodyParser('urlencoded', { limit: MAX_BODY_SIZE, extended: true });

  // Populates request.cookies, which the refresh token is read from.
  app.use(cookieParser());

  app.enableShutdownHooks();

  // No CORS: the Vite proxy and later Nginx keep the API same-origin, and CORS
  // only ever relaxes the same-origin policy.
}
```

## 13. `backend/src/config/kafka.config.ts`

```ts
import { registerAs } from '@nestjs/config';
import { requiredEnv } from './required-env.js';

export const kafkaConfig = registerAs('kafka', () => ({
  brokers: requiredEnv('KAFKA_BROKERS')
    .split(',')
    .map((broker) => broker.trim()),
  // Only the worker's modules use Kafka since Phase 10.
  clientId: 'event-ticketing-worker',
  // Prefixes every topic and group. Empty in the app; each e2e test app gets its own.
  namespace: '',
}));
```

## 14. `backend/src/config/env.validation.spec.ts`

```ts
import 'reflect-metadata';
import { validateEnv } from './env.validation.js';

// The values of .env.example, as strings, the way process.env holds them.
const VALID: Record<string, string> = {
  NODE_ENV: 'development',
  PORT: '3000',
  POSTGRES_HOST: 'localhost',
  POSTGRES_PORT: '5432',
  POSTGRES_USER: 'ticketing',
  POSTGRES_PASSWORD: 'change_me_locally',
  POSTGRES_DB: 'ticketing',
  DB_POOL_MAX: '10',
  DB_LOGGING: 'false',
  JWT_SECRET: 'a-generated-value-that-is-at-least-32-chars',
  JWT_ACCESS_TTL_SECONDS: '900',
  REFRESH_TOKEN_TTL_DAYS: '7',
  STARTING_CREDITS: '100',
  RESERVATION_TTL_MINUTES: '15',
  REDIS_HOST: 'localhost',
  REDIS_PORT: '6379',
  CACHE_TTL_SECONDS: '30',
  CACHE_DETAIL_TTL_SECONDS: '10',
  CACHE_MISSING_TTL_SECONDS: '10',
  RATE_LIMIT_WINDOW_SECONDS: '60',
  RATE_LIMIT_MAX: '120',
  RATE_LIMIT_AUTH_MAX: '10',
  KAFKA_BROKERS: '127.0.0.1:9092',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1025',
  MAIL_FROM: 'no-reply@event-ticketing.local',
  FRONTEND_URL: 'http://localhost:5173',
  PASSWORD_RESET_TTL_MINUTES: '30',
};

function without(name: string): Record<string, string> {
  const copy = { ...VALID };
  delete copy[name];
  return copy;
}

describe('validateEnv', () => {
  it('accepts .env.example and converts the strings it needs as numbers', () => {
    const env = validateEnv(VALID);

    expect(env.DB_POOL_MAX).toBe(10);
    expect(env.DB_LOGGING).toBe(false);
  });

  it('reports every broken variable at once, by name', () => {
    expect(() =>
      validateEnv({ ...without('JWT_SECRET'), DB_POOL_MAX: 'ten' }),
    ).toThrow(/Invalid environment configuration:[\s\S]*DB_POOL_MAX[\s\S]*JWT_SECRET/);
  });

  it.each([
    ['a JWT secret short enough to brute-force', { JWT_SECRET: 'short-secret' }],
    ['an access token that lives a day', { JWT_ACCESS_TTL_SECONDS: '86400' }],
    ['an environment name nobody handles', { NODE_ENV: 'staging' }],
  ])('refuses %s', (_label, override) => {
    expect(() => validateEnv({ ...VALID, ...override })).toThrow(
      new RegExp(Object.keys(override)[0] ?? ''),
    );
  });

  it.each(['172.30.10.10', '172.30.10.0/24', 'loopback', 'loopback, 172.30.10.10'])(
    'accepts TRUST_PROXY %j',
    (value) => {
      expect(validateEnv({ ...VALID, TRUST_PROXY: value }).TRUST_PROXY).toBe(value);
    },
  );

  it('needs no TRUST_PROXY at all, the development default', () => {
    expect(validateEnv(VALID).TRUST_PROXY).toBeUndefined();
  });

  it.each(['true', '1', '*', '', '172.30.10.10/'])('refuses TRUST_PROXY %j', (value) => {
    expect(() => validateEnv({ ...VALID, TRUST_PROXY: value })).toThrow(/TRUST_PROXY/);
  });
});
```

## 15. `backend/test/create-test-app.ts`

```ts
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { appConfig } from '../src/config/app.config.js';
import { kafkaConfig } from '../src/config/kafka.config.js';
import { OutboxScheduler } from '../src/outbox/outbox.scheduler.js';
import { ReservationExpiryScheduler } from '../src/reservation/reservation-expiry.scheduler.js';
import { TEST_NAMESPACE_PREFIX } from './support/kafka.js';

export interface TestAppOptions {
  // Keep the real Redis-backed limiter. Only the rate-limit suite wants it.
  rateLimit?: boolean;
  sweep?: boolean;
  // Off by default: suites call OutboxRelay.publishBatch() themselves.
  relay?: boolean;
  // What TRUST_PROXY would be; unset means X-Forwarded-For is ignored, as in development.
  trustProxy?: string;
}

// Never blocks, so a suite's own traffic cannot trip the limiter.
const unlimitedStorage: ThrottlerStorage = {
  increment: () =>
    Promise.resolve({
      totalHits: 1,
      timeToExpire: 60,
      isBlocked: false,
      timeToBlockExpire: 0,
    }),
};

/**
 * Boots the real application the way `main.ts` does, so end-to-end tests
 * exercise the actual global prefix, body limits, pipe and filter rather than a
 * differently-configured stand-in.
 *
 * Its infrastructure is the throwaway set started by `test/global-setup.ts`.
 */
export async function createTestApp(
  options: TestAppOptions = {},
): Promise<NestExpressApplication> {
  const builder = Test.createTestingModule({ imports: [AppModule] });

  // Its own topics and groups: no message from another suite, the dev server or an earlier run.
  builder.overrideProvider(kafkaConfig.KEY).useFactory({
    factory: () => ({
      ...kafkaConfig(),
      namespace: `${TEST_NAMESPACE_PREFIX}${randomUUID()}.`,
    }),
  });

  if (options.sweep !== true) {
    builder.overrideProvider(ReservationExpiryScheduler).useValue({});
  }

  if (options.relay !== true) {
    builder.overrideProvider(OutboxScheduler).useValue({});
  }

  if (options.rateLimit !== true) {
    builder.overrideProvider(ThrottlerStorage).useValue(unlimitedStorage);
  }

  if (options.trustProxy !== undefined) {
    const trustProxy = options.trustProxy;
    builder.overrideProvider(appConfig.KEY).useFactory({
      factory: () => ({ ...appConfig(), trustProxy }),
    });
  }

  const moduleFixture = await builder.compile();

  const app = moduleFixture.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();

  return app;
}
```

## 16. `backend/test/forwarded-for.e2e-spec.ts`

```ts
import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createTestApp } from './create-test-app.js';

// The throttler's own count of what is left in the caller's bucket for this route.
async function remaining(
  app: NestExpressApplication,
  path: string,
  forwardedFor: string,
): Promise<number> {
  const response = await request(app.getHttpServer()).get(path).set('X-Forwarded-For', forwardedFor);
  return Number(response.headers['x-ratelimit-remaining']);
}

// A bucket's window starts at its first hit, so each case uses a bucket nothing else touches.
describe('X-Forwarded-For and the rate limiter (e2e)', () => {
  describe('with no trusted proxy, as in development', () => {
    let app: NestExpressApplication;

    beforeAll(async () => {
      app = await createTestApp({ rateLimit: true });
    });

    afterAll(async () => {
      await app.close();
    });

    it('ignores the header: two forwarded addresses share the socket bucket', async () => {
      const path = `/api/v1/events/${randomUUID()}`;
      const first = await remaining(app, path, '203.0.113.1');

      expect(await remaining(app, path, '203.0.113.2')).toBe(first - 1);
    });
  });

  describe('behind a trusted proxy', () => {
    let app: NestExpressApplication;

    beforeAll(async () => {
      app = await createTestApp({ rateLimit: true, trustProxy: 'loopback' });
    });

    afterAll(async () => {
      await app.close();
    });

    it('gives each forwarded client a bucket of its own', async () => {
      const a = await remaining(app, '/api/v1/events', '203.0.113.11');

      expect(await remaining(app, '/api/v1/events', '203.0.113.12')).toBe(a);
    });

    it('never keys on an address the client wrote itself', async () => {
      const real = await remaining(app, '/api/v1/events', '203.0.113.21');

      expect(await remaining(app, '/api/v1/events', '198.51.100.7, 203.0.113.21')).toBe(real - 1);
    });
  });
});
```

## Notes for later

- `multer` 2.2.0 stays: `@nestjs/platform-express` 12.0.1 pins it, and no route accepts uploads,
  so its advisories cannot be reached. Clearing it means upgrading the Nest packages.
- `npm audit fix` crashed inside npm (`reading 'edgesOut'`). Targeted `npm update` and npm's
  `before` option kept every upgrade at least two weeks old.
- Host port 8080 belongs to an Apache on this machine, so the edge publishes 8081 (which only
  redirects) and 8443. Phase 12 moves to 80 and 443 with a real domain, Let's Encrypt replacing the
  self-signed certificate, and HSTS, which must never be sent on localhost.
- The development certificate expires a year after it is made; re-run
  `frontend/nginx/generate-dev-cert.sh`.
- On Docker Desktop every host client arrives from the gateway and shares one rate-limit bucket. On
  a Linux VPS, check that Docker's userland proxy does not hide client addresses the same way.
- `TRUST_PROXY` must name only the edge (`172.30.10.10`), and the fixed subnet `172.30.10.0/24`
  must stay free of other Docker networks.
- A request that lands on a replica that has just stopped waits out the 2 s connect timeout; one
  such request got a 504 instead of a retry. A shorter connect timeout or draining a replica before
  stopping it belongs with Phase 12's deploy procedure.
- `application_name` is `event-ticketing-api` for the worker too; `client_addr` separates the
  pools in `pg_stat_activity`.
- Remove the profiled containers with `docker compose down web api worker migrate seed-admin`
  before a plain `docker compose down`.
- `API_TARGET=http://localhost:3001` no longer works: the API has no host port.
- Git's `curl` on Windows has no HTTP/2 support; `openssl s_client -alpn h2` shows Nginx speaks it.
