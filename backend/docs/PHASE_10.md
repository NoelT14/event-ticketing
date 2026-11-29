# Phase 10: Containerization

The code of every file the phase touched, as it is in source (2026-11-21). `package-lock.json` is
left out, since npm generates it. The version with the reasoning, findings and broken-code proofs is
`git show d8e074a:backend/docs/PHASE_10.md`.

## 1. `compose.yaml`

```yaml
# Development infrastructure, plus the backend image under the "app" profile (Phase 10).
# `docker compose up -d` starts infrastructure only; development still runs on the host.
# Run `docker compose down api worker migrate seed-admin` before `docker compose down`: a plain down skips profiled services but removes their network.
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
x-backend-env: &backend-env
  # Inside the Compose network: service names and container ports.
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
  FRONTEND_URL: ${FRONTEND_URL}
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
    command: ["node", "node_modules/knex/bin/cli.js", "--knexfile", "knexfile.cjs", "migrate:latest"]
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
    # HTTP only: it never connects to Kafka or sends mail, so it waits for neither.
    depends_on:
      migrate:
        condition: service_completed_successfully
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy
    environment: *backend-env
    ports:
      # 3001 on the host, so start:dev can keep 3000.
      - "127.0.0.1:3001:3000"
    # Readiness: depends_on, the wait option of `up` and `docker ps` all ask "can it serve?".
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/api/v1/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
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
```

## 2. `backend/Dockerfile`

```dockerfile
FROM node:24.22.1-trixie-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY nest-cli.json tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build
# npm omits devDependencies when NODE_ENV is production; set here only, or the build above would lack them.
RUN NODE_ENV=production npm prune

FROM node:24.22.1-trixie-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

# The runtime never calls npm, npx, corepack or yarn.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg

# Root-owned on purpose: the process can read its code but not change it.
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY knexfile.cjs ./
COPY db ./db
COPY --from=build /app/dist ./dist

USER node
EXPOSE 3000
CMD ["node", "dist/api.js"]
```

## 3. `backend/.dockerignore`

```gitignore
# Allowlist: everything stays out of the build context unless named below.
*
!package.json
!package-lock.json
!nest-cli.json
!tsconfig.json
!tsconfig.build.json
!knexfile.cjs
!db
!src
# Tests are not compiled into the image; editing one must not invalidate the build layer.
src/**/*.spec.ts
```

## 4. `backend/package.json`, the dependencies (`knex` moved here; `argon2` and `dotenv` removed)

```json
  "dependencies": {
    "@confluentinc/kafka-javascript": "^1.11.0",
    "@nestjs/bullmq": "^12.0.0",
    "@nestjs/common": "^12.0.1",
    "@nestjs/config": "^12.0.0",
    "@nestjs/core": "^12.0.1",
    "@nestjs/jwt": "^12.0.1",
    "@nestjs/mapped-types": "*",
    "@nestjs/platform-express": "^12.0.1",
    "@nestjs/throttler": "^6.7.1",
    "@nestjs/typeorm": "^12.0.1",
    "@node-rs/argon2": "^2.2.0",
    "bullmq": "^6.3.12",
    "class-transformer": "^0.5.1",
    "class-validator": "^0.15.1",
    "cookie-parser": "^1.4.7",
    "ioredis": "^5.11.1",
    "knex": "^3.3.0",
    "nodemailer": "^10.1.7",
    "pg": "^8.23.0",
    "reflect-metadata": "^0.2.2",
    "rxjs": "^7.8.1",
    "typeorm": "^1.1.0"
  }
```

## 5. `backend/knexfile.cjs`

```js
// @ts-check
'use strict';

/**
 * Knex is a CLI-only migration tool here. It is never imported by the NestJS
 * application, so it does not share the app's module system.
 *
 * This file and the migrations are `.cjs` on purpose: `backend/package.json`
 * declares `"type": "module"`, which would make a plain `.js` file ESM, and the
 * Knex CLI loads its config and migrations with `require()`. A `.cjs` extension
 * is always CommonJS regardless of the package type, so the CLI works with no
 * flags, no loader and no transpiler.
 */

const fs = require('node:fs');
const path = require('node:path');

// The root .env Compose reads; absent in a container, which gets its variables injected.
const envFile = path.resolve(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

/** @type {import('knex').Knex.Config} */
const config = {
  client: 'pg',
  connection: {
    host: process.env.POSTGRES_HOST,
    port: Number(process.env.POSTGRES_PORT),
    user: process.env.POSTGRES_USER,
    password: process.env.POSTGRES_PASSWORD,
    database: process.env.POSTGRES_DB,
  },
  migrations: {
    directory: path.resolve(__dirname, 'db', 'migrations'),
    extension: 'cjs',
    loadExtensions: ['.cjs'],
  },
};

module.exports = config;
```

## 6. `backend/src/core.module.ts`

```ts
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { appConfig } from './config/app.config.js';
import { authConfig } from './config/auth.config.js';
import { databaseConfig } from './config/database.config.js';
import { validateEnv } from './config/env.validation.js';
import { kafkaConfig } from './config/kafka.config.js';
import { mailConfig } from './config/mail.config.js';
import { redisConfig } from './config/redis.config.js';
import { DatabaseModule } from './database/database.module.js';
import { QueueModule } from './queue/queue.module.js';

// What both processes need: configuration, the database and the BullMQ root.
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      // One .env at the repository root is the single source of truth for both
      // Docker Compose and this application, so the database credentials cannot
      // drift apart. Resolved against the working directory, which is
      // `backend/` for every npm script here. From Phase 10 the container gets
      // its variables injected and reads no file at all.
      envFilePath: '../.env',

      load: [
        appConfig,
        databaseConfig,
        authConfig,
        redisConfig,
        kafkaConfig,
        mailConfig,
      ],
      validate: validateEnv,
    }),
    DatabaseModule,
    QueueModule,
  ],
})
export class CoreModule {}
```

## 7. `backend/src/api.module.ts`

```ts
import { Module, ValidationPipe } from '@nestjs/common';
import { ConfigModule, ConfigType } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_PIPE, Reflector } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './auth/auth.module.js';
import { CacheModule } from './cache/cache.module.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { validationExceptionFactory } from './common/validation/validation-exception-factory.js';
import { redisConfig } from './config/redis.config.js';
import { CoreModule } from './core.module.js';
import { CreditsModule } from './credits/credits.module.js';
import { EventModule } from './event/event.module.js';
import { HealthModule } from './health/health.module.js';
import { OrganizationModule } from './organization/organization.module.js';
import { RateLimitModule } from './rate-limit/rate-limit.module.js';
import { RedisThrottlerStorage } from './rate-limit/redis-throttler.storage.js';
import { STRICT_RATE_LIMIT } from './rate-limit/strict-rate-limit.decorator.js';
import { RedisModule } from './redis/redis.module.js';
import { ReservationModule } from './reservation/reservation.module.js';
import { SalesModule } from './sales/sales.module.js';
import { TicketTypeModule } from './ticket-type/ticket-type.module.js';

// HTTP only. Nothing here may import KafkaModule or run a worker, schedule or consumer.
@Module({
  imports: [
    CoreModule,
    RedisModule,
    CacheModule,
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule.forFeature(redisConfig), RateLimitModule],
      inject: [redisConfig.KEY, RedisThrottlerStorage, Reflector],
      useFactory: (
        config: ConfigType<typeof redisConfig>,
        storage: RedisThrottlerStorage,
        reflector: Reflector,
      ) => ({
        storage,
        throttlers: [
          {
            name: 'default',
            ttl: config.rateLimitWindowSeconds * 1000,
            limit: config.rateLimitMax,
          },
          {
            name: 'auth',
            ttl: config.rateLimitWindowSeconds * 1000,
            limit: config.rateLimitAuthMax,
            skipIf: (context) =>
              reflector.get<boolean>(
                STRICT_RATE_LIMIT,
                context.getHandler(),
              ) !== true,
          },
        ],
      }),
    }),
    HealthModule,
    // UsersModule arrives through AuthModule
    AuthModule,
    OrganizationModule,
    EventModule,
    TicketTypeModule,
    CreditsModule,
    ReservationModule,
    SalesModule,
  ],
  providers: [
    {
      // Registered through the DI container rather than
      // `app.useGlobalPipes()`, so global behaviour is declared in one place
      // and can take injected dependencies later without being rewritten.
      provide: APP_PIPE,
      useValue: new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: false },
        exceptionFactory: validationExceptionFactory,
      }),
    },
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class ApiModule {}
```

## 8. `backend/src/worker.module.ts`

```ts
import { Module } from '@nestjs/common';
import { PasswordResetWorkerModule } from './auth/password-reset-worker.module.js';
import { CoreModule } from './core.module.js';
import { OutboxRelayModule } from './outbox/outbox-relay.module.js';
import { MaintenanceModule } from './queue/maintenance.module.js';
import { ReservationExpiryModule } from './reservation/reservation-expiry.module.js';
import { TicketSalesModule } from './sales/ticket-sales.module.js';

// Every BullMQ worker, job schedule, Kafka consumer and the outbox relay. No HTTP server.
@Module({
  imports: [
    CoreModule,
    MaintenanceModule,
    OutboxRelayModule,
    ReservationExpiryModule,
    TicketSalesModule,
    PasswordResetWorkerModule,
  ],
})
export class WorkerModule {}
```

## 9. `backend/src/app.module.ts`

```ts
import { Module } from '@nestjs/common';
import { ApiModule } from './api.module.js';
import { WorkerModule } from './worker.module.js';

// Both halves in one process for start:dev and the tests; containers run api.ts and worker.ts.
@Module({
  imports: [ApiModule, WorkerModule],
})
export class AppModule {}
```

## 10. `backend/src/http-server.ts`

```ts
import { Logger, type Type } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { API_PREFIX, configureApp } from './app.setup.js';
import { appConfig } from './config/app.config.js';

// Shared by main.ts and api.ts, so the API container boots exactly as development does.
export async function startHttpServer(rootModule: Type<unknown>): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(rootModule);
  const config = app.get<ConfigType<typeof appConfig>>(appConfig.KEY);

  configureApp(app);

  await app.listen(config.port);

  Logger.log(
    `API listening on http://localhost:${String(config.port)}${API_PREFIX}`,
    'Bootstrap',
  );
}
```

## 11. `backend/src/main.ts`

```ts
import 'reflect-metadata';
import { AppModule } from './app.module.js';
import { startHttpServer } from './http-server.js';

// API and worker in one process, for start:dev and the browser tests.
await startHttpServer(AppModule);
```

## 12. `backend/src/api.ts`

```ts
import 'reflect-metadata';
import { ApiModule } from './api.module.js';
import { startHttpServer } from './http-server.js';

// The API container: HTTP only.
await startHttpServer(ApiModule);
```

## 13. `backend/src/worker.ts`

```ts
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module.js';

// The worker container: no HTTP server. Open queue and Kafka connections keep the process alive.
const app = await NestFactory.createApplicationContext(WorkerModule);
app.enableShutdownHooks();

Logger.log('Worker started', 'Bootstrap');
```

## 14. `backend/src/queue/queue.module.ts`

```ts
import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { redisConfig } from '../config/redis.config.js';

@Module({
  imports: [
    ConfigModule.forFeature(redisConfig),
    BullModule.forRootAsync({
      imports: [ConfigModule.forFeature(redisConfig)],
      inject: [redisConfig.KEY],
      useFactory: (config: ConfigType<typeof redisConfig>) => ({
        connection: { host: config.host, port: config.port },
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 1000 },
          // Under noeviction, an unbounded job history fills memory.
          removeOnComplete: { age: 3600, count: 100 },
          removeOnFail: { age: 86400 },
        },
      }),
    }),
  ],
})
export class QueueModule {}
```

## 15. `backend/src/queue/maintenance.module.ts`

```ts
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { MaintenanceProcessor } from './maintenance.processor.js';
import { MaintenanceScheduler } from './maintenance.scheduler.js';
import { MAINTENANCE_QUEUE } from './queue.constants.js';

@Module({
  imports: [BullModule.registerQueue({ name: MAINTENANCE_QUEUE }), AuthModule],
  providers: [MaintenanceProcessor, MaintenanceScheduler],
})
export class MaintenanceModule {}
```

## 16. `backend/src/outbox/outbox.module.ts`

```ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OutboxEvent } from './outbox-event.entity.js';
import { OutboxService } from './outbox.service.js';

// The writing side only; publishing lives in OutboxRelayModule, in the worker.
@Module({
  imports: [TypeOrmModule.forFeature([OutboxEvent])],
  providers: [OutboxService],
  exports: [OutboxService],
})
export class OutboxModule {}
```

## 17. `backend/src/outbox/outbox-relay.module.ts`

```ts
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { KafkaModule } from '../kafka/kafka.module.js';
import { OutboxEvent } from './outbox-event.entity.js';
import { OUTBOX_QUEUE } from './outbox-queue.js';
import { OutboxModule } from './outbox.module.js';
import { OutboxProcessor } from './outbox.processor.js';
import { OutboxRelay } from './outbox.relay.js';
import { OutboxScheduler } from './outbox.scheduler.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([OutboxEvent]),
    OutboxModule,
    KafkaModule,
    BullModule.registerQueue({
      name: OUTBOX_QUEUE,
      defaultJobOptions: {
        // The next tick is the retry; a job every second must not pile up history.
        attempts: 1,
        removeOnComplete: { age: 60, count: 100 },
        removeOnFail: { age: 86400, count: 1000 },
      },
    }),
  ],
  providers: [OutboxRelay, OutboxProcessor, OutboxScheduler],
})
export class OutboxRelayModule {}
```

## 18. `backend/src/reservation/reservation.module.ts`

```ts
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { appConfig } from '../config/app.config.js';
import { Event } from '../event/event.entity.js';
import { OutboxModule } from '../outbox/outbox.module.js';
import { Payment } from '../payment/payment.entity.js';
import { TicketType } from '../ticket-type/ticket-type.entity.js';
import { User } from '../users/user.entity.js';
import { Reservation } from './reservation.entity.js';
import { ReservationController } from './reservation.controller.js';
import { ReservationService } from './reservation.service.js';

// No PaymentModule: nothing outside a confirmation writes the ledger, and a
// module with one entity and no routes would be a folder pretending to be a
// boundary.
@Module({
  imports: [
    // Event is TicketType's relation target; the worker loads no EventModule.
    TypeOrmModule.forFeature([Reservation, TicketType, Payment, User, Event]),
    ConfigModule.forFeature(appConfig),
    AuthModule,
    OutboxModule,
  ],
  controllers: [ReservationController],
  providers: [ReservationService],
  exports: [ReservationService],
})
export class ReservationModule {}
```

## 19. `backend/src/reservation/reservation-expiry.module.ts`

```ts
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { KafkaModule } from '../kafka/kafka.module.js';
import { ReservationExpiryConsumer } from './reservation-expiry.consumer.js';
import { ReservationExpiryProcessor } from './reservation-expiry.processor.js';
import { ReservationExpiryScheduler } from './reservation-expiry.scheduler.js';
import { RESERVATION_QUEUE } from './reservation-queue.js';
import { ReservationModule } from './reservation.module.js';

@Module({
  imports: [
    ReservationModule,
    KafkaModule,

    // Five attempts with exponential backoff covers about 30 seconds of
    // transient failure: enough for a database restart, short of a real defect.
    BullModule.registerQueue({
      name: RESERVATION_QUEUE,
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: { age: 3600, count: 1000 },
        // Failures outlive successes: a failed job is the only one worth
        // reading afterwards.
        removeOnFail: { age: 86400 },
      },
    }),
  ],
  providers: [
    ReservationExpiryProcessor,
    ReservationExpiryScheduler,
    ReservationExpiryConsumer,
  ],
})
export class ReservationExpiryModule { }
```

## 20. `backend/src/sales/sales.module.ts`

```ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { Reservation } from '../reservation/reservation.entity.js';
import { EventSalesController } from './event-sales.controller.js';
import { EventSalesService } from './event-sales.service.js';
import { TicketTypeSales } from './ticket-type-sales.entity.js';

// Read side of the sales model; TicketSalesModule feeds it. AuthModule: @UseGuards builds guards here.
@Module({
  imports: [TypeOrmModule.forFeature([TicketTypeSales, Reservation]), AuthModule],
  controllers: [EventSalesController],
  providers: [EventSalesService],
})
export class SalesModule {}
```

## 21. `backend/src/sales/ticket-sales.module.ts`

```ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { InboxEntry } from '../kafka/inbox-entry.entity.js';
import { KafkaModule } from '../kafka/kafka.module.js';
import { Reservation } from '../reservation/reservation.entity.js';
import { TicketTypeSales } from './ticket-type-sales.entity.js';
import { TicketSalesProjector } from './ticket-sales.projector.js';

// The write side of the sales read model, fed from Kafka; SalesModule is the read side.
@Module({
  imports: [
    TypeOrmModule.forFeature([TicketTypeSales, InboxEntry, Reservation]),
    KafkaModule,
  ],
  providers: [TicketSalesProjector],
})
export class TicketSalesModule {}
```

## 22. `backend/src/auth/auth.module.ts`

```ts
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { JwtModule, type JwtModuleOptions } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { authConfig } from '../config/auth.config.js';
import { mailConfig } from '../config/mail.config.js';
import { MailModule } from '../mail/mail.module.js';
import { UsersModule } from '../users/users.module.js';
import { AccessTokenService } from './access-token.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PasswordResetToken } from './password-reset-token.entity.js';
import { PASSWORD_RESET_QUEUE } from './password-reset.constants.js';
import { PasswordResetService } from './password-reset.service.js';
import { PasswordService } from './password.service.js';
import { RefreshToken } from './refresh-token.entity.js';
import { RefreshTokenService } from './refresh-token.service.js';
import { RolesGuard } from './roles.guard.js';

@Module({
  imports: [
    UsersModule,
    MailModule,
    ConfigModule.forFeature(authConfig),
    ConfigModule.forFeature(mailConfig),
    TypeOrmModule.forFeature([RefreshToken, PasswordResetToken]),
    // The root defaults: three attempts with exponential backoff, a bounded history.
    BullModule.registerQueue({ name: PASSWORD_RESET_QUEUE }),

    JwtModule.registerAsync({
      inject: [authConfig.KEY],
      useFactory: (auth: ConfigType<typeof authConfig>): JwtModuleOptions => ({
        secret: auth.jwtSecret,
        signOptions: {
          algorithm: 'HS256',
          expiresIn: auth.accessTtlSeconds,
        },
        verifyOptions: {
          // Pinned: without this the token's own alg header is trusted.
          algorithms: ['HS256'],
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    PasswordService,
    AccessTokenService,
    RefreshTokenService,
    PasswordResetService,
    JwtAuthGuard,
    RolesGuard,
  ],
  exports: [JwtAuthGuard, RolesGuard, AccessTokenService, UsersModule, RefreshTokenService, PasswordResetService],
})
export class AuthModule { }
```

## 23. `backend/src/auth/password-reset-worker.module.ts`

```ts
import { Module } from '@nestjs/common';
import { AuthModule } from './auth.module.js';
import { PasswordResetProcessor } from './password-reset.processor.js';

// The queue is registered in AuthModule, where the API adds to it.
@Module({
  imports: [AuthModule],
  providers: [PasswordResetProcessor],
})
export class PasswordResetWorkerModule {}
```

## 24. `backend/src/users/users.module.ts`

```ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Organization } from '../organization/organization.entity.js';
import { User } from './user.entity.js';
import { UsersService } from './users.service.js';

@Module({
  // forFeature is what registers the entity with the connection, which is why
  // `autoLoadEntities` works without any glob paths. Organization is User's
  // relation target, needed wherever this module loads without OrganizationModule.
  imports: [TypeOrmModule.forFeature([User, Organization])],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
```

## 25. `backend/src/scripts/seed.module.ts`

```ts
import { Module } from '@nestjs/common';
import { PasswordService } from '../auth/password.service.js';
import { CoreModule } from '../core.module.js';
import { UsersModule } from '../users/users.module.js';

// Only what seeding needs: no HTTP, no queue workers, no Kafka.
@Module({
  imports: [CoreModule, UsersModule],
  providers: [PasswordService],
})
export class SeedModule {}
```

## 26. `backend/src/scripts/seed-admin.ts`

```ts
import { NestFactory } from '@nestjs/core';
import { MIN_PASSWORD_LENGTH } from '../auth/password-policy.js';
import { PasswordService } from '../auth/password.service.js';
import { requiredEnv } from '../config/required-env.js';
import { Role } from '../users/role.js';
import { UsersService } from '../users/users.service.js';
import { SeedModule } from './seed.module.js';

async function main(): Promise<void> {
  // Context first: ConfigModule is what loads the root .env into process.env,
  // so ADMIN_EMAIL does not exist until after this line.
  const context = await NestFactory.createApplicationContext(SeedModule, {
    logger: ['error', 'warn'],
  });

  try {
    const email = requiredEnv('ADMIN_EMAIL').trim().toLowerCase();
    const password = requiredEnv('ADMIN_PASSWORD');

    // The most privileged account must not be the one account whose password
    // the register endpoint would have refused.
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(
        `ADMIN_PASSWORD must be at least ${String(MIN_PASSWORD_LENGTH)} characters.`,
      );
    }

    const users = context.get(UsersService);
    const existing = await users.findByEmail(email);

    if (existing !== null) {
      await users.setRole(existing.id, Role.Admin);
      console.log(`Promoted ${email} to ADMIN`);
      return;
    }

    const passwordHash = await context.get(PasswordService).hash(password);
    await users.create(email, passwordHash, Role.Admin);
    console.log(`Created ADMIN ${email}`);
  } finally {
    await context.close();
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
```

## 27. `backend/src/health/health.controller.ts`

```ts
import {
  Controller,
  Get,
  Inject,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { SkipThrottle } from '@nestjs/throttler';
import { REDIS } from '../redis/redis.module.js';
import type { Redis } from 'ioredis';


type DependencyState = 'up' | 'down';

interface HealthReport {
  status: 'ok' | 'degraded' | 'error';
  database: DependencyState;
  cache: DependencyState;
  uptimeSeconds: number;
}

interface LivenessReport {
  status: 'ok';
  uptimeSeconds: number;
}

// Hand-written, not @nestjs/terminus: two dependencies and two questions, alive and ready.
@SkipThrottle()
@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Inject(REDIS)
    private readonly redis: Redis,
  ) { }

  // Readiness: can this instance serve traffic? Compose's healthcheck asks this one.
  @Get()
  async check(): Promise<HealthReport> {
    const [database, cache] = await Promise.all([
      this.pingDatabase(),
      this.pingCache(),
    ]);

    const report: HealthReport = {
      status: this.statusFrom(database, cache),
      database,
      cache,
      uptimeSeconds: Math.floor(process.uptime()),
    };

    // Postgres down is an outage; Redis down is slower, not broken. Reporting
    // 503 for a cache miss would take the whole site out of a load balancer
    // over something the application already survives.
    if (database === 'down') {
      throw new ServiceUnavailableException(report);
    }

    return report;
  }

  // Liveness: touches no dependency, so an outage elsewhere can never fail it.
  @Get('live')
  live(): LivenessReport {
    return { status: 'ok', uptimeSeconds: Math.floor(process.uptime()) };
  }

  private statusFrom(
    database: DependencyState,
    cache: DependencyState,
  ): HealthReport['status'] {
    if (database === 'down') {
      return 'error';
    }

    return cache === 'down' ? 'degraded' : 'ok';
  }

  private async pingDatabase(): Promise<DependencyState> {
    try {
      // Raw SQL, deliberately: the canonical liveness probe. There is no schema
      // to query, and the point is to prove the pool can round-trip a query.
      await this.dataSource.query('SELECT 1');
      return 'up';
    } catch (error) {
      this.logger.error(
        'Database health check failed',
        error instanceof Error ? error.stack : String(error),
      );
      return 'down';
    }


  }

  private async pingCache(): Promise<DependencyState> {
    try {
      return (await this.redis.ping()) === 'PONG' ? 'up' : 'down';
    } catch (error) {
      this.logger.error(
        'Redis health check failed',
        error instanceof Error ? error.stack : String(error),
      );
      return 'down';
    }
  }
}
```

## 28. `backend/src/health/health.controller.spec.ts`

```ts
import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { REDIS } from '../redis/redis.module.js';
import { HealthController } from './health.controller.js';

// Stubs for the two dependencies the report covers; each test decides how they answer.
function dependencies() {
  return {
    dataSource: { query: vi.fn(() => Promise.resolve([{ '?column?': 1 }])) },
    redis: { ping: vi.fn(() => Promise.resolve('PONG')) },
  };
}

describe('HealthController', () => {
  let stubs: ReturnType<typeof dependencies>;
  let health: HealthController;

  beforeEach(async () => {
    stubs = dependencies();

    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: DataSource, useValue: stubs.dataSource },
        { provide: REDIS, useValue: stubs.redis },
      ],
    }).compile();

    Logger.overrideLogger(false);
    health = moduleRef.get(HealthController);
  });

  it('reports ok when both dependencies answer', async () => {
    await expect(health.check()).resolves.toMatchObject({
      status: 'ok',
      database: 'up',
      cache: 'up',
    });
  });

  it('stays serving, degraded, when only Redis is down', async () => {
    stubs.redis.ping.mockRejectedValue(new Error('ECONNREFUSED'));

    await expect(health.check()).resolves.toMatchObject({
      status: 'degraded',
      database: 'up',
      cache: 'down',
    });
  });

  it('answers 503 with the report when the database is down', async () => {
    stubs.dataSource.query.mockRejectedValue(new Error('ECONNREFUSED'));

    const error: unknown = await health.check().catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getResponse()).toMatchObject({
      status: 'error',
      database: 'down',
      cache: 'up',
    });
  });

  it('answers live without touching either dependency, even when both are down', () => {
    stubs.dataSource.query.mockRejectedValue(new Error('ECONNREFUSED'));
    stubs.redis.ping.mockRejectedValue(new Error('ECONNREFUSED'));

    expect(health.live()).toMatchObject({ status: 'ok' });
    expect(stubs.dataSource.query).not.toHaveBeenCalled();
    expect(stubs.redis.ping).not.toHaveBeenCalled();
  });
});
```

## 29. `backend/test/process-split.e2e-spec.ts`

```ts
import { WorkerHost } from '@nestjs/bullmq';
import type { Type } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants.js';
import { getMetadataArgsStorage } from 'typeorm';
import { ApiModule } from '../src/api.module.js';
import { PasswordResetProcessor } from '../src/auth/password-reset.processor.js';
import { KafkaEventConsumer } from '../src/kafka/kafka-event-consumer.js';
import { KafkaService } from '../src/kafka/kafka.service.js';
import { OutboxProcessor } from '../src/outbox/outbox.processor.js';
import { OutboxRelay } from '../src/outbox/outbox.relay.js';
import { OutboxScheduler } from '../src/outbox/outbox.scheduler.js';
import { MaintenanceProcessor } from '../src/queue/maintenance.processor.js';
import { MaintenanceScheduler } from '../src/queue/maintenance.scheduler.js';
import { ReservationExpiryConsumer } from '../src/reservation/reservation-expiry.consumer.js';
import { ReservationExpiryProcessor } from '../src/reservation/reservation-expiry.processor.js';
import { ReservationExpiryScheduler } from '../src/reservation/reservation-expiry.scheduler.js';
import { TicketSalesProjector } from '../src/sales/ticket-sales.projector.js';
import { SeedModule } from '../src/scripts/seed.module.js';
import { WorkerModule } from '../src/worker.module.js';

// Everything that runs without an HTTP request: it belongs in the worker and nowhere in the API.
const BACKGROUND: Type<unknown>[] = [
  KafkaService,
  MaintenanceProcessor,
  MaintenanceScheduler,
  OutboxRelay,
  OutboxProcessor,
  OutboxScheduler,
  ReservationExpiryProcessor,
  ReservationExpiryScheduler,
  ReservationExpiryConsumer,
  TicketSalesProjector,
  PasswordResetProcessor,
];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function providerClass(provider: unknown): Type<unknown> | undefined {
  if (typeof provider === 'function') {
    return provider as Type<unknown>;
  }
  if (!isObject(provider)) {
    return undefined;
  }
  if (typeof provider.useClass === 'function') {
    return provider.useClass as Type<unknown>;
  }
  return typeof provider.provide === 'function' ? (provider.provide as Type<unknown>) : undefined;
}

// A TypeOrmModule.forFeature repository provider names its entity here.
function providerEntity(provider: unknown): Function | undefined {
  if (!isObject(provider) || !isObject(provider.targetEntitySchema)) {
    return undefined;
  }
  const target = provider.targetEntitySchema.target;
  return typeof target === 'function' ? target : undefined;
}

interface Reachable {
  providers: Set<Type<unknown>>;
  entities: Set<Function>;
}

// Read from the module declarations, so no connection is opened and nothing starts.
function reachableFrom(root: Type<unknown>): Reachable {
  const reachable: Reachable = { providers: new Set(), entities: new Set() };
  const visited = new Set<unknown>();

  const visit = (entry: unknown): void => {
    // A promise is ConfigModule.forRoot: configuration, no providers of ours.
    if (visited.has(entry) || entry instanceof Promise) {
      return;
    }
    visited.add(entry);

    let imports: unknown[];
    let providers: unknown[];
    if (typeof entry === 'function') {
      imports = asList(Reflect.getMetadata(MODULE_METADATA.IMPORTS, entry));
      providers = asList(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, entry));
    } else if (isObject(entry) && typeof entry.forwardRef === 'function') {
      visit((entry.forwardRef as () => unknown)());
      return;
    } else if (isObject(entry) && typeof entry.module === 'function') {
      visit(entry.module);
      imports = asList(entry.imports);
      providers = asList(entry.providers);
    } else {
      return;
    }

    for (const provider of providers) {
      const cls = providerClass(provider);
      if (cls !== undefined) {
        reachable.providers.add(cls);
      }
      const entity = providerEntity(provider);
      if (entity !== undefined) {
        reachable.entities.add(entity);
      }
    }
    imports.forEach(visit);
  };

  visit(root);
  return reachable;
}

// TypeORM refuses to start when a registered entity relates to one that is not registered.
function missingRelationTargets(entities: Set<Function>): string[] {
  const missing: string[] = [];
  for (const relation of getMetadataArgsStorage().relations) {
    if (typeof relation.target !== 'function' || !entities.has(relation.target)) {
      continue;
    }
    const type: unknown = relation.type;
    // Relations are declared as `() => Entity`; an arrow function has no prototype.
    const related: unknown =
      typeof type === 'function' && type.prototype === undefined ? (type as () => unknown)() : type;
    if (typeof related === 'function' && !entities.has(related)) {
      missing.push(`${relation.target.name}#${relation.propertyName} -> ${related.name}`);
    }
  }
  return missing;
}

describe('process split', () => {
  it('the API holds no Kafka client, BullMQ worker, consumer, schedule or relay', () => {
    const { providers } = reachableFrom(ApiModule);

    expect(BACKGROUND.filter((cls) => providers.has(cls)).map((cls) => cls.name)).toEqual([]);

    // Catches a background class added later that is not on the list above.
    const runners = [...providers].filter(
      (cls) =>
        cls.prototype instanceof WorkerHost || cls.prototype instanceof KafkaEventConsumer,
    );
    expect(runners.map((cls) => cls.name)).toEqual([]);
  });

  it('the worker holds every one of them', () => {
    const { providers } = reachableFrom(WorkerModule);

    expect(BACKGROUND.filter((cls) => !providers.has(cls)).map((cls) => cls.name)).toEqual([]);
  });

  it.each([
    ['ApiModule', ApiModule],
    ['WorkerModule', WorkerModule],
    ['SeedModule', SeedModule],
  ])('%s registers every entity its relations point to', (_name, root) => {
    expect(missingRelationTargets(reachableFrom(root).entities)).toEqual([]);
  });
});
```

## 30. `backend/test/health.e2e-spec.ts`

```ts
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createTestApp } from './create-test-app.js';

describe('Health (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('reports the database as up behind the /api/v1 prefix', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(200);

    expect(response.body).toMatchObject({ status: 'ok', database: 'up' });
    expect(typeof response.body.uptimeSeconds).toBe('number');
  });

  it('answers liveness behind the /api/v1 prefix, reporting no dependency', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/health/live')
      .expect(200);

    expect(response.body).toEqual({ status: 'ok', uptimeSeconds: expect.any(Number) });
  });

  it('does not serve the route without the global prefix', async () => {
    await request(app.getHttpServer()).get('/health').expect(404);
  });
});
```

## 31. `backend/test/security.e2e-spec.ts`

```ts
import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AccessTokenService } from '../src/auth/access-token.service.js';
import { createTestApp } from './create-test-app.js';

interface RouteLayer {
  route?: { path: string; methods: Record<string, boolean> };
}

interface Route {
  method: string;
  path: string;
}

// Anything not listed here must refuse a caller without a token.
const PUBLIC = new Set([
  'GET /api/v1/health',
  'GET /api/v1/health/live',
  'POST /api/v1/auth/register',
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/refresh',
  'POST /api/v1/auth/logout',
  'POST /api/v1/auth/password-reset',
  'POST /api/v1/auth/password-reset/confirm',
  'GET /api/v1/events',
  'GET /api/v1/events/:id',
]);

const PASSWORD = 'a-long-enough-password';

// Truncates outbox, payments, reservations, ticket_types, events, users, organizations.
describe('Security (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let organizerToken: string;
  let buyerToken: string;
  let organizationId: string;
  let eventId: string;
  let tierId: string;

  function server(): ReturnType<NestExpressApplication['getHttpServer']> {
    return app.getHttpServer();
  }

  // Read from Express itself, so a route added later is covered without editing this file.
  function registeredRoutes(): Route[] {
    const express: unknown = app.getHttpAdapter().getInstance();
    const { stack } = (express as { router: { stack: RouteLayer[] } }).router;

    return stack.flatMap((layer) =>
      layer.route === undefined
        ? []
        : Object.keys(layer.route.methods).map((method) => ({
            method: method.toUpperCase(),
            path: layer.route?.path ?? '',
          })),
    );
  }

  async function insertUser(
    role: 'USER' | 'ORGANIZER',
    organization: string | null,
  ): Promise<string> {
    const [user]: { id: string }[] = await dataSource.query(
      `INSERT INTO users (email, password_hash, role, organization_id)
       VALUES ($1, 'unused', $2, $3) RETURNING id`,
      [`${randomUUID()}@example.com`, role, organization],
    );

    if (user === undefined) {
      throw new Error('No user was created');
    }

    return (await app.get(AccessTokenService).issue(user.id)).accessToken;
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);

    await dataSource.query(
      'TRUNCATE TABLE outbox, payments, reservations, ticket_types, events, users, organizations CASCADE',
    );

    const [organization]: { id: string }[] = await dataSource.query(
      `INSERT INTO organizations (name) VALUES ('Secure Venue') RETURNING id`,
    );
    organizationId = organization?.id ?? '';

    const [event]: { id: string }[] = await dataSource.query(
      `INSERT INTO events (organization_id, name, starts_at, ends_at, status)
       VALUES ($1, 'Show', now() + interval '1 day', now() + interval '2 days', 'PUBLISHED')
       RETURNING id`,
      [organizationId],
    );
    eventId = event?.id ?? '';

    const [tier]: { id: string }[] = await dataSource.query(
      `INSERT INTO ticket_types (event_id, name, price_credits, quantity_total, quantity_available)
       VALUES ($1, 'General', 10, 5, 5) RETURNING id`,
      [eventId],
    );
    tierId = tier?.id ?? '';

    organizerToken = await insertUser('ORGANIZER', organizationId);
    buyerToken = await insertUser('USER', null);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('authentication on every route', () => {
    it('every route outside the public list refuses an anonymous caller with 401', async () => {
      const routes = registeredRoutes();
      const answered: string[] = [];

      for (const { method, path } of routes) {
        if (PUBLIC.has(`${method} ${path}`)) {
          continue;
        }

        const url = path.replace(/:\w+/g, randomUUID());
        const response = await request(server())[
          method.toLowerCase() as 'get' | 'post' | 'patch' | 'put' | 'delete'
        ](url);

        if (response.status !== 401) {
          answered.push(`${method} ${path} answered ${String(response.status)}`);
        }
      }

      expect(routes.length).toBeGreaterThan(PUBLIC.size);
      expect(answered).toEqual([]);
    });

    it('the public list names only routes that exist', () => {
      const routes = new Set(
        registeredRoutes().map(({ method, path }) => `${method} ${path}`),
      );

      expect([...PUBLIC].filter((route) => !routes.has(route))).toEqual([]);
    });
  });

  describe('mass assignment', () => {
    // A valid body plus one field only the server may set. Each must be refused, not ignored.
    const cases: [string, () => request.Test, string][] = [
      [
        'role at registration',
        () =>
          request(server())
            .post('/api/v1/auth/register')
            .send({ email: `${randomUUID()}@example.com`, password: PASSWORD, role: 'ADMIN' }),
        'role',
      ],
      [
        'credits at registration',
        () =>
          request(server())
            .post('/api/v1/auth/register')
            .send({ email: `${randomUUID()}@example.com`, password: PASSWORD, credits: 1_000_000 }),
        'credits',
      ],
      [
        'another buyer on a reservation',
        () =>
          request(server())
            .post('/api/v1/reservations')
            .set('Authorization', `Bearer ${buyerToken}`)
            .send({ ticketTypeId: tierId, quantity: 1, userId: randomUUID() }),
        'userId',
      ],
      [
        'a status on a reservation',
        () =>
          request(server())
            .post('/api/v1/reservations')
            .set('Authorization', `Bearer ${buyerToken}`)
            .send({ ticketTypeId: tierId, quantity: 1, status: 'CONFIRMED' }),
        'status',
      ],
      [
        'another organization on a new event',
        () =>
          request(server())
            .post(`/api/v1/organizations/${organizationId}/events`)
            .set('Authorization', `Bearer ${organizerToken}`)
            .send({
              name: 'Gala',
              startsAt: new Date(Date.now() + 86_400_000).toISOString(),
              endsAt: new Date(Date.now() + 172_800_000).toISOString(),
              organizationId: randomUUID(),
            }),
        'organizationId',
      ],
      [
        'publishing through an edit',
        () =>
          request(server())
            .patch(`/api/v1/events/${eventId}`)
            .set('Authorization', `Bearer ${organizerToken}`)
            .send({ name: 'Renamed', status: 'PUBLISHED' }),
        'status',
      ],
      [
        'inventory on a new tier',
        () =>
          request(server())
            .post(`/api/v1/events/${eventId}/ticket-types`)
            .set('Authorization', `Bearer ${organizerToken}`)
            .send({ name: 'VIP', priceCredits: 50, quantityTotal: 5, quantityAvailable: 500 }),
        'quantityAvailable',
      ],
      [
        'inventory on a tier edit',
        () =>
          request(server())
            .patch(`/api/v1/ticket-types/${tierId}`)
            .set('Authorization', `Bearer ${organizerToken}`)
            .send({ name: 'General', quantityAvailable: 500 }),
        'quantityAvailable',
      ],
    ];

    it.each(cases)('refuses %s with 400', async (_label, send, field) => {
      const response = await send().expect(400);

      expect(response.body.details).toContainEqual(
        expect.objectContaining({ field }),
      );
    });

    it('wrote nothing while refusing', async () => {
      const [counts]: { reservations: string; tiers: string; available: number }[] =
        await dataSource.query(
          `SELECT (SELECT count(*) FROM reservations) AS reservations,
                  (SELECT count(*) FROM ticket_types) AS tiers,
                  (SELECT quantity_available FROM ticket_types WHERE id = $1) AS available`,
          [tierId],
        );

      expect(counts).toEqual({ reservations: '0', tiers: '1', available: 5 });
    });
  });

  describe('prototype pollution', () => {
    afterEach(() => {
      // Belt and braces: never let one leak into the rest of the run.
      delete (Object.prototype as Record<string, unknown>).role;
    });

    it.each([
      ['__proto__', '{"__proto__": {"role": "ADMIN"}}'],
      ['constructor.prototype', '{"constructor": {"prototype": {"role": "ADMIN"}}}'],
    ])('a %s key in a body changes neither the account nor any object', async (_label, extra) => {
      const email = `${randomUUID()}@example.com`;
      const body = `{"email": "${email}", "password": "${PASSWORD}", ${extra.slice(1, -1)}}`;

      // class-transformer skips these two keys outright, so the whitelist never sees them.
      await request(server())
        .post('/api/v1/auth/register')
        .set('Content-Type', 'application/json')
        .send(body)
        .expect(201);

      expect(({} as Record<string, unknown>).role).toBeUndefined();

      const rows: { role: string }[] = await dataSource.query(
        'SELECT role FROM users WHERE email = $1',
        [email],
      );
      expect(rows).toEqual([{ role: 'USER' }]);
    });

    it('a __proto__ key in a query string changes no object', async () => {
      await request(server()).get('/api/v1/events?__proto__[role]=ADMIN&limit=5');

      expect(({} as Record<string, unknown>).role).toBeUndefined();
    });
  });

  it('stores SQL in a name as text, because every query is parameterized', async () => {
    const name = "Robert'); DROP TABLE events;";

    const created = await request(server())
      .post(`/api/v1/organizations/${organizationId}/events`)
      .set('Authorization', `Bearer ${organizerToken}`)
      .send({
        name,
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        endsAt: new Date(Date.now() + 172_800_000).toISOString(),
      })
      .expect(201);

    const rows: { name: string }[] = await dataSource.query(
      'SELECT name FROM events WHERE id = $1',
      [created.body.id],
    );

    expect(rows).toEqual([{ name }]);
  });
});
```

## 32. `frontend/Dockerfile`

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

# Only the built files. Nothing serves them before Phase 11, which copies them into Nginx.
FROM scratch AS dist
COPY --from=build /app/dist /
```

## 33. `frontend/.dockerignore`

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
# tsc -b checks these too, so the image builds exactly as the host does.
!playwright.config.ts
!e2e
!public
!src
```

## Notes for later

- The worker has no healthcheck and no service has a restart policy. Both are Phase 12 (D6's
  worker half).
- One environment and one validation serve both processes: the worker receives `JWT_SECRET`,
  because `AuthModule` registers `JwtModule`, and the API receives Kafka and SMTP settings it
  never uses.
- The worker connects to Kafka as `event-ticketing-api` (`kafkaConfig.clientId`).
- `vite` 8.2.0 to 8.2.3 carries six dev-server advisories and `source-map-js` one; fixed from
  `vite` 8.2.4, not bumped. None reaches `dist`.
- npm 11.19 in the image warns about install scripts outside `allowScripts`, and librdkafka arrives
  through one. Re-run the probe that loads both native modules whenever the base image changes.
- Base images are pinned by tag, not by digest (Phase 12).
- Remove the profiled containers with `docker compose down api worker migrate seed-admin` before a
  plain `docker compose down`, or the stopped ones keep a deleted network's id.
- Host ports on `127.0.0.1` are shared with every Compose project on the machine.
- Rollback is manual (`migrate:rollback` through the image), and the migrator shares the API's
  database user (Phase 12).
- Two processes hold two pools, 20 of Postgres's default 100 connections; Phase 11's second API
  replica makes it 30.
- `docker inspect` shows injected secrets in plain text (Phase 12).
- The browser path through the Vite proxy to the API container was driven with curl, not a browser.
- An entity's relation targets must be registered wherever the entity is loaded;
  `test/process-split.e2e-spec.ts` checks it for every root.
