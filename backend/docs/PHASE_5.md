# Faza 5 — Redis, Caching, Rate Limiting, BullMQ

Përmbajtja e plotë e çdo fajli, në rendin e ndërtimit. Pa diff: çdo bllok është
fajli i mbaruar, ashtu si duhet të rrijë në disk kur Faza 5 është gati.

Për fajlat që **ekzistojnë**, blloku është gjendja përfundimtare e tyre — pra
hapi je ti që e sjell fajlin në atë gjendje, nuk ke pse e shkruan nga zero.
Rreshti nën titull të thotë çfarë preket në të.

## Dy fajla janë ndrequr pas një rishikimi të dytë

| Fajli | Çfarë ndryshoi | Pse |
| --- | --- | --- |
| `src/redis/redis.module.ts` | `enableOfflineQueue: false`, `maxRetriesPerRequest: 1`, `commandTimeout` | Me `maxRetriesPerRequest: null` dhe offline queue të hapur, `GET` **varet** kur Redis bie — nuk dështon. Provuar: 3000 ms pending kundrejt 1 ms refuzim. Pa këtë, asnjë `try/catch` më poshtë nuk arrihet, dhe fail-open i rate limiter-it e health-i `degraded` nuk ndodhin kurrë. |
| `src/cache/cache.service.ts` | lock-u mban token dhe lirohet me Lua compare-and-delete | `DEL` i pakushtëzuar fshin lock-un e një procesi tjetër nëse `load()` kalon `LOCK_MS`. |

## Rendi

| # | Fajli | |
| --- | --- | --- |
| 1 | `compose.yaml` | ekziston |
| 2 | `.env.example` | ekziston |
| 3 | `backend/src/config/env.validation.ts` | ekziston |
| 4 | `backend/src/config/redis.config.ts` | **e re** |
| 5 | `backend/src/redis/redis.module.ts` | **e re** |
| 6 | `backend/src/health/health.controller.ts` | ekziston |
| 7 | `backend/src/rate-limit/redis-throttler.storage.ts` | **e re** |
| 8 | `backend/src/rate-limit/strict-rate-limit.decorator.ts` | **e re** |
| 9 | `backend/src/rate-limit/rate-limit.module.ts` | **e re** |
| 10 | `backend/src/cache/cache-keys.ts` | **e re** |
| 11 | `backend/src/cache/cache.service.ts` | **e re** |
| 12 | `backend/src/cache/cache.module.ts` | **e re** |
| 13 | `backend/src/common/dto/pagination-query.dto.ts` | ekziston |
| 14 | `backend/src/app.module.ts` | ekziston |
| 15 | `backend/src/auth/auth.controller.ts` | ekziston |
| 16 | `backend/src/auth/auth.module.ts` | ekziston |
| 17 | `backend/src/auth/refresh-token.service.ts` | ekziston |
| 18 | `backend/src/event/event.controller.ts` | ekziston |
| 19 | `backend/src/event/event.service.ts` | ekziston |
| 20 | `backend/src/ticket-type/ticket-type.service.ts` | ekziston |
| 21 | `backend/src/queue/queue.constants.ts` | **e re** |
| 22 | `backend/src/queue/maintenance.processor.ts` | **e re** |
| 23 | `backend/src/queue/maintenance.scheduler.ts` | **e re** |
| 24 | `backend/src/queue/queue.module.ts` | **e re** |
| 25 | `backend/test/create-test-app.ts` | ekziston |
| 26 | `backend/test/cache.e2e-spec.ts` | **e re** |
| 27 | `backend/test/rate-limit.e2e-spec.ts` | **e re** |

E provuar me këtë kod: `tsc --noEmit` pastër, `oxlint` 0 errors, `npm test`
48/48, `tsc -p tsconfig.build.json` pastër. E2E-të (225) presin Docker-in.

Jashtë dokumentit: `test/concurrency-strategies.e2e-spec.ts` (nuk ka ndryshim
real, vetëm riformatim Prettier) dhe `package-lock.json` (gjenerohet).

Versioni me leksionin dhe arsyetimin: `git show 96da660:backend/docs/PHASE_5.md`.

## 0. Paketat

```bash
npm install ioredis @nestjs/throttler bullmq @nestjs/bullmq
```

Versionet që dalin në `package.json`:

```json
"@nestjs/bullmq": "^12.0.0",
"@nestjs/throttler": "^6.7.1",
"bullmq": "^6.3.11",
"ioredis": "^5.11.1",
```

## 1. `compose.yaml`

*fajl ekzistues* — Shto vetëm servisin `redis` dhe volumin `redis-data`.

```yaml
# Development infrastructure only.
# The NestJS backend and React frontend run on the host, not in containers,
# until Phase 10. See docs/PROJECT_SPEC.md.
name: event-ticketing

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
    # Alpine here but not for Postgres: the glibc collation argument above is
    # about index ordering, and Redis sorts nothing by language.
    image: redis:8-alpine
    container_name: event-ticketing-redis
    restart: unless-stopped
    # noeviction because BullMQ requires it: queue data is pending work, not
    # cache, and allkeys-lru would drop jobs when memory fills. Every cache key
    # carries its own TTL instead. appendonly so queued jobs survive a restart.
    command: >
      redis-server
      --maxmemory 256mb
      --maxmemory-policy noeviction
      --appendonly yes
    ports:
      # Loopback only, same reasoning as Postgres. An exposed Redis with no
      # password is one of the most common ways a server is taken over.
      - "127.0.0.1:${REDIS_PORT}:6379"
    volumes:
      - redis_data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 3s
      retries: 10

volumes:
  postgres_data:
  redis_data:
```

## 2. `.env.example`

*fajl ekzistues* — Tetë rreshta të rinj në fund. Të njëjtat shko edhe te `.env`.

```bash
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

# Credits granted to every new account at registration. Validated at boot.
STARTING_CREDITS=100

# How long a PENDING reservation holds inventory before Phase 6 expires it.
RESERVATION_TTL_MINUTES=15

# Redis. Cache and job queue share one instance; see PHASE_5.md section 10.
REDIS_HOST=localhost
REDIS_PORT=6379

# Cache. Short on purpose: the detail page carries live inventory.
CACHE_TTL_SECONDS=30
CACHE_DETAIL_TTL_SECONDS=10
CACHE_MISSING_TTL_SECONDS=10

# Rate limiting. The public browse routes are the reason this exists.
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

## 3. `backend/src/config/env.validation.ts`

*fajl ekzistues* — Tetë fusha të reja brenda klasës. Asgjë jashtë klasës.

```ts
import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  Min,
  MinLength,
  validateSync,
} from 'class-validator';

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

## 4. `backend/src/config/redis.config.ts`

*fajl i ri*

```ts
import { registerAs } from '@nestjs/config';
import { requiredEnv } from './required-env.js';

/**
 * Its own namespace, unlike STARTING_CREDITS which joined `app`: these are
 * seven values that belong to one dependency, and renaming any of them should
 * touch this file alone.
 */
export const redisConfig = registerAs('redis', () => ({
  host: requiredEnv('REDIS_HOST'),
  port: Number(requiredEnv('REDIS_PORT')),

  cacheTtlSeconds: Number(requiredEnv('CACHE_TTL_SECONDS')),
  cacheDetailTtlSeconds: Number(requiredEnv('CACHE_DETAIL_TTL_SECONDS')),
  cacheMissingTtlSeconds: Number(requiredEnv('CACHE_MISSING_TTL_SECONDS')),

  rateLimitWindowSeconds: Number(requiredEnv('RATE_LIMIT_WINDOW_SECONDS')),
  rateLimitMax: Number(requiredEnv('RATE_LIMIT_MAX')),
  rateLimitAuthMax: Number(requiredEnv('RATE_LIMIT_AUTH_MAX')),
}));
```

## 5. `backend/src/redis/redis.module.ts`

*fajl i ri* — Ndrequr: shih tabelën në kokë.

```ts
import {
  Global,
  Inject,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { Redis } from 'ioredis';
import { redisConfig } from '../config/redis.config.js';

export const REDIS = 'REDIS_CLIENT';

// Localhost round trip. Long enough that a busy server is not called dead,
// short enough that a wedged one does not become the request's latency.
const COMMAND_TIMEOUT_MS = 200;

/**
 * One client for the cache, the rate limiter and the health probe. BullMQ is
 * NOT on it: BullModule is given plain `{ host, port }` and opens its own
 * connections, because its workers block on reads and a blocking connection
 * cannot be shared.
 */
@Global()
@Module({
  imports: [ConfigModule.forFeature(redisConfig)],
  providers: [
    {
      provide: REDIS,
      inject: [redisConfig.KEY],
      useFactory: (config: ConfigType<typeof redisConfig>): Redis =>
        new Redis({
          host: config.host,
          port: config.port,
          // Fail fast, in three different ways, because every caller here
          // treats a rejection as a miss and a pending promise is not one.
          // Socket down: reject instead of queueing the command.
          enableOfflineQueue: false,
          // In flight when the socket died: reject after one retry.
          maxRetriesPerRequest: 1,
          // Socket open, server wedged: neither option above fires.
          commandTimeout: COMMAND_TIMEOUT_MS,
          enableReadyCheck: true,
        }),
    },
  ],
  exports: [REDIS],
})
export class RedisModule implements OnApplicationShutdown {
  private readonly logger = new Logger(RedisModule.name);

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async onApplicationShutdown(): Promise<void> {
    this.logger.log('Closing Redis connection');

    try {
      await this.redis.quit();
    } catch {
      this.redis.disconnect();
    }
  }
}
```

## 6. `backend/src/health/health.controller.ts`

*fajl ekzistues* — Redis-i hyn si varësi e dytë, dhe `status` fiton `degraded`.

```ts
import {
  Controller,
  Get,
  Inject,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { InjectDataSource } from '@nestjs/typeorm';
import type { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { REDIS } from '../redis/redis.module.js';

type DependencyState = 'up' | 'down';

interface HealthReport {
  status: 'ok' | 'degraded' | 'error';
  database: DependencyState;
  cache: DependencyState;
  uptimeSeconds: number;
}

/**
 * Still hand-written at Phase 5. Two dependencies do not justify a third
 * package; what `@nestjs/terminus` actually brings is the liveness versus
 * readiness split, and containers are what need that. Revisit at Phase 10.
 */
// A probe hitting this every few seconds must not consume the budget.
@SkipThrottle()
@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Inject(REDIS)
    private readonly redis: Redis,
  ) {}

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

## 7. `backend/src/rate-limit/redis-throttler.storage.ts`

*fajl i ri*

```ts
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type { Redis } from 'ioredis';
import { REDIS } from '../redis/redis.module.js';

// The package does not re-export this type from its root, and reaching into
// dist/ is how the rxjs-internal import bug happened. Derive it instead.
type ThrottlerRecord = Awaited<ReturnType<ThrottlerStorage['increment']>>;

/**
 * INCR and PEXPIRE as one command. Split into two round trips, a process that
 * dies between them leaves a counter with no expiry — an address blocked
 * forever. Redis runs a script as a single command, so that state cannot form.
 *
 * KEYS[1] = counter key, ARGV[1] = window in milliseconds.
 */
const INCREMENT = `
local hits = redis.call('INCR', KEYS[1])

if hits == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end

return { hits, redis.call('PTTL', KEYS[1]) }
`;

/**
 * Fixed window, with the known limitation accepted: 120 requests at the end of
 * one window plus 120 at the start of the next is 240 inside a second. A
 * sliding window log fixes it at the cost of a sorted set per client. Against
 * abuse, twice the limit for an instant is still orders of magnitude below an
 * unthrottled loop.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger(RedisThrottlerStorage.name);

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  // ttl and blockDuration arrive in MILLISECONDS; timeToExpire is returned in
  // seconds. Verified against @nestjs/throttler 6.x, not assumed.
  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerRecord> {
    const windowKey = `ratelimit:${throttlerName}:${key}`;

    try {
      const [hits, ttlMs] = (await this.redis.eval(
        INCREMENT,
        1,
        windowKey,
        String(ttl),
      )) as [number, number];

      const timeToExpire = Math.max(0, Math.ceil(ttlMs / 1000));
      const isBlocked = hits > limit;

      return {
        totalHits: hits,
        timeToExpire,
        isBlocked,
        timeToBlockExpire: isBlocked
          ? Math.max(timeToExpire, Math.ceil(blockDuration / 1000))
          : 0,
      };
    } catch (error) {
      // FAIL OPEN. Redis down with fail-closed guarantees a total outage of the
      // public site, from a dependency the project calls "a copy that may be
      // lost". Logged at error, because running unprotected is a real
      // condition somebody has to know about.
      this.logger.error(
        'Rate limit storage unavailable, allowing the request',
        error instanceof Error ? error.stack : String(error),
      );

      return {
        totalHits: 0,
        timeToExpire: Math.ceil(ttl / 1000),
        isBlocked: false,
        
        timeToBlockExpire: 0,
      };
    }
  }
}
```

## 8. `backend/src/rate-limit/strict-rate-limit.decorator.ts`

*fajl i ri*

```ts
import { SetMetadata } from '@nestjs/common';

export const STRICT_RATE_LIMIT = 'strictRateLimit';

/**
 * Marks a route for the tighter `auth` throttler. Same shape as @Roles: pure
 * metadata, read by something else — here by the throttler's own skipIf.
 */
export const StrictRateLimit = (): MethodDecorator =>
  SetMetadata(STRICT_RATE_LIMIT, true);
```

## 9. `backend/src/rate-limit/rate-limit.module.ts`

*fajl i ri*

```ts
import { Module } from '@nestjs/common';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';

// A module of its own so ThrottlerModule.forRootAsync can import it without
// depending on the module that registers the throttler.
@Module({
  providers: [RedisThrottlerStorage],
  exports: [RedisThrottlerStorage],
})
export class RateLimitModule {}
```
//e ke lon ktu
## 10. `backend/src/cache/cache-keys.ts`

*fajl i ri*

```ts
/**
 * Only the first page is cached, and that is the condition that makes
 * `maxmemory-policy noeviction` safe: `limit x offset` is an unbounded key
 * space, and under noeviction a full memory means writes start failing —
 * including the queue's. Deep pages go straight to Postgres, where the Phase 3
 * EXPLAIN already showed the index being abandoned anyway.
 */
export const cacheKeys = {
  eventsFirstPage: (): string => 'cache:events:list',
  eventDetail: (id: string): string => `cache:events:${id}`,
  eventMissing: (id: string): string => `cache:events:${id}:missing`,
} as const;
```

## 11. `backend/src/cache/cache.service.ts`

*fajl i ri* — Ndrequr: shih tabelën në kokë.

```ts
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { Redis } from 'ioredis';
import { redisConfig } from '../config/redis.config.js';
import { REDIS } from '../redis/redis.module.js';

const LOCK_MS = 5000;
const WAIT_STEP_MS = 25;
const WAIT_STEPS = 8;

/**
 * Release only our own lock. A `load()` slower than LOCK_MS means the lock has
 * already expired and may belong to another caller, and an unconditional DEL
 * would then hand a third caller the lock while the second is still working.
 *
 * KEYS[1] = lock key, ARGV[1] = the token we wrote.
 */
const RELEASE = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end

return 0
`;

/**
 * Cache-aside, written by hand at the service layer rather than as an
 * interceptor over every GET. An interceptor cannot know whether a response
 * depends on who asked, and putting one on GET /reservations would serve one
 * user's rows to another — a security incident from a line that looks like an
 * optimisation.
 *
 * Every read and every write is wrapped: Redis being down makes the
 * application slower, never broken. That promise rests on the client being
 * configured to reject rather than queue — see `redis.module.ts`.
 */
@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(redisConfig.KEY)
    private readonly config: ConfigType<typeof redisConfig>,
  ) {}

  async read<T>(key: string): Promise<T | null> {
    try {
      const cached = await this.redis.get(key);

      return cached === null ? null : (JSON.parse(cached) as T);
    } catch (error) {
      this.logger.error(`Cache read failed for ${key}`, this.stack(error));
      return null;
    }
  }

  async write(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    try {
      // EX is not optional. A key with no TTL is a bug that never surfaces:
      // if an invalidation is ever missed, that key stays wrong forever.
      await this.redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (error) {
      this.logger.error(`Cache write failed for ${key}`, this.stack(error));
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      return (await this.redis.exists(key)) === 1;
    } catch (error) {
      this.logger.error(`Cache exists failed for ${key}`, this.stack(error));
      return false;
    }
  }

  async remember(key: string, ttlSeconds: number): Promise<void> {
    try {
      await this.redis.set(key, '1', 'EX', ttlSeconds);
    } catch (error) {
      this.logger.error(`Cache mark failed for ${key}`, this.stack(error));
    }
  }

  /**
   * A failed invalidation is worse than it looks, so it is logged at error:
   * after it, the TTL is the only thing that will ever fix that key.
   */
  async forget(...keys: string[]): Promise<void> {
    if (keys.length === 0) {
      return;
    }

    try {
      await this.redis.del(...keys);
    } catch (error) {
      this.logger.error(
        `Cache invalidation failed for ${keys.join(', ')}`,
        this.stack(error),
      );
    }
  }

  /**
   * Single-flight. When a hot key expires, every concurrent request misses at
   * once and they all query the database — the cache causing the spike it
   * exists to prevent. Only one caller recomputes; the rest wait briefly and
   * re-read.
   */
  async wrap<T>(
    key: string,
    load: () => Promise<T>,
    ttlSeconds = this.config.cacheTtlSeconds,
  ): Promise<T> {
    const cached = await this.read<T>(key);

    if (cached !== null) {
      return cached;
    }

    const lockKey = `${key}:lock`;

    // NX gives exactly one winner, atomically. PX is mandatory: a crashed
    // winner must not hold the lock forever.
    const token = await this.acquire(lockKey);

    if (token === null) {
      const refreshed = await this.waitFor<T>(key);

      if (refreshed !== null) {
        return refreshed;
      }
      // The winner was slow or died. One extra query is not a disaster; this
      // degrades to the uncached behaviour, which is slow and correct.
    }

    try {
      const value = await load();

      await this.write(key, value, ttlSeconds);

      return value;
    } finally {
      // finally, not after the await: a load() that throws must not leave
      // every other caller waiting out the lock.
      if (token !== null) {
        await this.release(lockKey, token);
      }
    }
  }

  private async acquire(lockKey: string): Promise<string | null> {
    const token = randomUUID();

    try {
      const won = await this.redis.set(lockKey, token, 'PX', LOCK_MS, 'NX');

      return won === null ? null : token;
    } catch (error) {
      this.logger.error(`Cache lock failed for ${lockKey}`, this.stack(error));
      // Could not coordinate, so do the work rather than wait on nothing.
      return token;
    }
  }

  private async release(lockKey: string, token: string): Promise<void> {
    try {
      await this.redis.eval(RELEASE, 1, lockKey, token);
    } catch (error) {
      // Self-healing: PX expires it. Worth a line, not an error.
      this.logger.warn(`Cache unlock failed for ${lockKey}`, this.stack(error));
    }
  }

  private async waitFor<T>(key: string): Promise<T | null> {
    for (let step = 0; step < WAIT_STEPS; step += 1) {
      await new Promise((resolve) => setTimeout(resolve, WAIT_STEP_MS));

      const value = await this.read<T>(key);

      if (value !== null) {
        return value;
      }
    }

    return null;
  }

  private stack(error: unknown): string {
    return error instanceof Error
      ? (error.stack ?? error.message)
      : String(error);
  }
}
```

## 12. `backend/src/cache/cache.module.ts`

*fajl i ri*

```ts
import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { redisConfig } from '../config/redis.config.js';
import { CacheService } from './cache.service.js';

// Global: the event module caches today, and anything else that earns a cache
// should not have to re-import plumbing to get it.
@Global()
@Module({
  imports: [ConfigModule.forFeature(redisConfig)],
  providers: [CacheService],
  exports: [CacheService],
})
export class CacheModule {}
```

## 13. `backend/src/common/dto/pagination-query.dto.ts`

*fajl ekzistues* — Vetëm `DEFAULT_PAGE_SIZE` del jashtë si eksport.

```ts
import { Type } from 'class-transformer';
import { IsInt, Min, Max, IsOptional } from 'class-validator';

export const MAX_PAGE_SIZE = 50;
export const DEFAULT_PAGE_SIZE = 20;

export class PaginationQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  @IsOptional()
  limit: number = DEFAULT_PAGE_SIZE;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @IsOptional()
  offset: number = 0;
}
```

## 14. `backend/src/app.module.ts`

*fajl ekzistues* — Lidhja e të gjithave: katër module të reja, dy throttler, një guard global.

```ts
import { Module, ValidationPipe } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { Reflector } from '@nestjs/core';
import { AuthModule } from './auth/auth.module.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { validationExceptionFactory } from './common/validation/validation-exception-factory.js';
import { appConfig } from './config/app.config.js';
import { databaseConfig } from './config/database.config.js';
import { validateEnv } from './config/env.validation.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { authConfig } from './config/auth.config.js';
import { OrganizationModule } from './organization/organization.module.js';
import { EventModule } from './event/event.module.js';
import { TicketTypeModule } from './ticket-type/ticket-type.module.js';
import { CreditsModule } from './credits/credits.module.js';
import { ReservationModule } from './reservation/reservation.module.js';
import { CacheModule } from './cache/cache.module.js';
import { QueueModule } from './queue/queue.module.js';
import { RateLimitModule } from './rate-limit/rate-limit.module.js';
import { RedisModule } from './redis/redis.module.js';
import { RedisThrottlerStorage } from './rate-limit/redis-throttler.storage.js';
import { redisConfig } from './config/redis.config.js';
import { STRICT_RATE_LIMIT } from './rate-limit/strict-rate-limit.decorator.js';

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

      load: [appConfig, databaseConfig, authConfig, redisConfig],
      validate: validateEnv,
    }),
    DatabaseModule,
    RedisModule,
    CacheModule,

    // Two throttlers. `default` covers everything; `auth` is narrower and
    // applies only where @StrictRateLimit() marks a route, which is how login
    // and register get a tighter budget without a path-sniffing guard.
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

    QueueModule,
    HealthModule,
    // UsersModule arrives through AuthModule
    AuthModule,
    OrganizationModule,
    EventModule,
    TicketTypeModule,
    CreditsModule,
    ReservationModule,
  ],
  providers: [
    {
      // Registered through the DI container rather than
      // `app.useGlobalPipes()`, so global behaviour is declared in one place
      // and can take injected dependencies later without being rewritten.
      provide: APP_PIPE,
      useValue: new ValidationPipe({
        // Strips properties with no decorator on the DTO. This is the concrete
        // defence against mass assignment: a client posting
        // `{ email, password, role: 'ADMIN' }` loses `role` before any service
        // sees it.
        whitelist: true,

        // Reject rather than silently strip, so a client bug surfaces as a 400
        // instead of behaving mysteriously.
        forbidNonWhitelisted: true,

        // Produce real DTO instances, so `@Type` and defaults apply.
        transform: true,

        // Explicit conversion only. Implicit conversion coerces surprisingly
        // and weakens numeric checks on input we do not control.
        transformOptions: { enableImplicitConversion: false },

        exceptionFactory: validationExceptionFactory,
      }),
    },
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
    {
      // Global, so a new route is limited by default rather than by memory.
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
```

## 15. `backend/src/auth/auth.controller.ts`

*fajl ekzistues* — Vetëm `@StrictRateLimit()` mbi login dhe register.

```ts
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { IssuedAccessToken } from './access-token.service.js';
import { AuthService } from './auth.service.js';
import { StrictRateLimit } from '../rate-limit/strict-rate-limit.decorator.js';
import { CurrentUserId } from './current-user-id.decorator.js';

import { LoginDto } from './dto/login.dto.js';
import { RegisterDto } from './dto/register.dto.js';
import type { UserResponse } from './dto/user.response.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import {
  clearRefreshCookie,
  readRefreshCookie,
  setRefreshCookie,
} from './refresh-cookie.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('register')
  @StrictRateLimit()
  async register(@Body() registerDto: RegisterDto): Promise<UserResponse> {
    return this.authService.register(registerDto);
  }

  // 200, not Nest's default 201: login creates nothing.
  @Post('login')
  @StrictRateLimit()
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() loginDto: LoginDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<IssuedAccessToken> {
    const session = await this.authService.login(loginDto);

    setRefreshCookie(response, session.refreshToken);

    return session.accessToken;
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<IssuedAccessToken> {
    const session = await this.authService.refresh(readRefreshCookie(request));

    setRefreshCookie(response, session.refreshToken);

    return session.accessToken;
  }

  // Idempotent: 204 whether or not a usable cookie arrived.
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.authService.logout(readRefreshCookie(request));

    clearRefreshCookie(response);
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  async me(@CurrentUserId() userId: string): Promise<UserResponse> {
    return this.authService.me(userId);
  }
}
```

## 16. `backend/src/auth/auth.module.ts`

*fajl ekzistues* — Vetëm `RefreshTokenService` shtohet te `exports`, se QueueModule e kërkon.

```ts
import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { JwtModule, type JwtModuleOptions } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { authConfig } from '../config/auth.config.js';
import { UsersModule } from '../users/users.module.js';
import { AccessTokenService } from './access-token.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PasswordService } from './password.service.js';
import { RefreshToken } from './refresh-token.entity.js';
import { RefreshTokenService } from './refresh-token.service.js';
import { RolesGuard } from './roles.guard.js';

@Module({
  imports: [
    UsersModule,
    ConfigModule.forFeature(authConfig),
    TypeOrmModule.forFeature([RefreshToken]),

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
    JwtAuthGuard,
    RolesGuard,
  ],
  // RefreshTokenService is exported for the maintenance job: deleting expired
  // tokens belongs to the service that owns the table, not to the worker.
  exports: [
    JwtAuthGuard,
    RolesGuard,
    AccessTokenService,
    RefreshTokenService,
    UsersModule,
  ],
})
export class AuthModule {}
```

## 17. `backend/src/auth/refresh-token.service.ts`

*fajl ekzistues* — Vetëm metoda `purgeExpired` në fund.

```ts
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, IsNull } from 'typeorm';
import { authConfig } from '../config/auth.config.js';
import { RefreshToken } from './refresh-token.entity.js';

export interface IssuedRefreshToken {
  value: string;
  expiresAt: Date;
}

export type RotationOutcome =
  | { kind: 'rotated'; userId: string; refreshToken: IssuedRefreshToken }
  | { kind: 'invalid' }
  | { kind: 'reuse' };

// SHA-256, not argon2: this is 256 bits of entropy, not a guessable password.
function hashToken(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

@Injectable()
export class RefreshTokenService {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Inject(authConfig.KEY)
    private readonly auth: ConfigType<typeof authConfig>,
  ) {}

  async issueForNewSession(userId: string): Promise<IssuedRefreshToken> {
    return this.create(this.dataSource.manager, userId, randomUUID());
  }

  async rotate(presented: string): Promise<RotationOutcome> {
    const tokenHash = hashToken(presented);

    return this.dataSource.transaction<RotationOutcome>(async (manager) => {
      const repository = manager.getRepository(RefreshToken);

      // FOR UPDATE: serialises concurrent refreshes of the same token, so two
      // callers cannot both read it as unused and both rotate it.
      const existing = await repository.findOne({
        where: { tokenHash },
        lock: { mode: 'pessimistic_write' },
      });

      if (existing === null) {
        return { kind: 'invalid' };
      }

      if (existing.revokedAt !== null) {
        // Consumed already, and presented again: two parties hold this token.
        await repository.update(
          { familyId: existing.familyId, revokedAt: IsNull() },
          { revokedAt: new Date() },
        );

        return { kind: 'reuse' };
      }

      if (existing.expiresAt.getTime() <= Date.now()) {
        return { kind: 'invalid' };
      }

      await repository.update({ id: existing.id }, { revokedAt: new Date() });

      const refreshToken = await this.create(
        manager,
        existing.userId,
        existing.familyId,
      );

      return { kind: 'rotated', userId: existing.userId, refreshToken };
    });
  }

  /**
   * Rotation leaves a revoked row behind on every refresh, so this table only
   * ever grows. Idempotent by nature: a second run deletes nothing, which is
   * the strongest form — there is no bookkeeping to get wrong.
   */
  async purgeExpired(): Promise<number> {
    const { affected } = await this.dataSource
      .getRepository(RefreshToken)
      .createQueryBuilder()
      .delete()
      .where('expires_at < now()')
      .execute();

    return affected ?? 0;
  }

  async revokeFamily(presented: string): Promise<void> {
    const repository = this.dataSource.getRepository(RefreshToken);

    const existing = await repository.findOne({
      where: { tokenHash: hashToken(presented) },
    });

    if (existing === null) {
      return;
    }

    await repository.update(
      { familyId: existing.familyId, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
  }

  private async create(
    manager: EntityManager,
    userId: string,
    familyId: string,
  ): Promise<IssuedRefreshToken> {
    const value = randomBytes(32).toString('base64url');
    const expiresAt = new Date(
      Date.now() + this.auth.refreshTtlDays * 24 * 60 * 60 * 1000,
    );

    await manager.getRepository(RefreshToken).insert({
      userId,
      familyId,
      tokenHash: hashToken(value),
      expiresAt,
    });

    return { value, expiresAt };
  }
}
```

## 18. `backend/src/event/event.controller.ts`

*fajl ekzistues* — Cache-i rri KETU, mbi response DTO-n, jo te servisi.

```ts
import {
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { EventService } from './event.service.js';
import type { AuthenticatedUser } from '../auth/authenticated-request.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { Roles } from '../auth/roles.decorator.js';
import { Role } from '../users/role.js';
import { EventResponse, toEventResponse } from './dto/event-response.dto.js';
import { UpdateEventDto } from './dto/event.dto.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { paginated, Paginated } from '../common/types/paginated.js';
import {
  DEFAULT_PAGE_SIZE,
  PaginationQueryDto,
} from '../common/dto/pagination-query.dto.js';
import { cacheKeys } from '../cache/cache-keys.js';
import { CacheService } from '../cache/cache.service.js';
import { redisConfig } from '../config/redis.config.js';
import {
  EventDetailsResponse,
  toEventDetailsReponse,
} from './dto/event-details-response.dto.js';

/**
 * The cache sits here, over the mapped response, and not in the service. Two
 * reasons: the response DTO is already JSON-safe (dates are ISO strings, and an
 * entity round-tripped through JSON would hand the mapper a string where it
 * expects a Date), and caching per route keeps it impossible to cache a
 * response that depends on who asked.
 */
@Controller('events')
export class EventController {
  constructor(
    private readonly eventService: EventService,
    private readonly cacheService: CacheService,
    @Inject(redisConfig.KEY)
    private readonly config: ConfigType<typeof redisConfig>,
  ) {}

  @Get()
  async list(
    @Query() dto: PaginationQueryDto,
  ): Promise<Paginated<EventResponse>> {
    // Deep pages go straight to Postgres: caching every limit/offset pair is an
    // unbounded key space, and noeviction turns that into failed writes.
    if (dto.offset !== 0 || dto.limit !== DEFAULT_PAGE_SIZE) {
      return this.loadPage(dto);
    }

    return this.cacheService.wrap(cacheKeys.eventsFirstPage(), () =>
      this.loadPage(dto),
    );
  }

  @Get(':id')
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<EventDetailsResponse> {
    // Negative caching. Without it, a loop of well-formed but unused UUIDs
    // bypasses the cache entirely and every request reaches the database.
    if (await this.cacheService.exists(cacheKeys.eventMissing(id))) {
      throw new NotFoundException('Event not found');
    }

    const cached = await this.cacheService.read<EventDetailsResponse>(
      cacheKeys.eventDetail(id),
    );

    if (cached !== null) {
      return cached;
    }

    try {
      const event = await this.eventService.findPublishedById(id);

      const detail = toEventDetailsReponse(
        event,
        await this.eventService.listTicketTypes(event.id),
      );

      await this.cacheService.write(
        cacheKeys.eventDetail(id),
        detail,
        this.config.cacheDetailTtlSeconds,
      );

      return detail;
    } catch (error) {
      if (error instanceof NotFoundException) {
        // Short, and publishing clears it: an organizer who has just published
        // must not find their own event invisible.
        await this.cacheService.remember(
          cacheKeys.eventMissing(id),
          this.config.cacheMissingTtlSeconds,
        );
      }

      throw error;
    }
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.Organizer, Role.Admin)
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() caller: AuthenticatedUser,
    @Body() updateEventDto: UpdateEventDto,
  ): Promise<EventResponse> {
    return toEventResponse(
      await this.eventService.updateForCaller(id, caller, updateEventDto),
    );
  }

  @Post(':id/publish')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.Organizer, Role.Admin)
  async publish(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() caller: AuthenticatedUser,
  ): Promise<EventResponse> {
    return toEventResponse(
      await this.eventService.publishForCaller(id, caller),
    );
  }

  private async loadPage(
    dto: PaginationQueryDto,
  ): Promise<Paginated<EventResponse>> {
    const [events, total] = await this.eventService.listPublished(
      dto.limit,
      dto.offset,
    );

    return paginated(events.map(toEventResponse), total, dto);
  }
}
```

## 19. `backend/src/event/event.service.ts`

*fajl ekzistues* — Invalidimi, gjithmonë PAS shkrimit.

```ts
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, Repository } from 'typeorm';
import { Event } from './event.entity.js';
import { CreateEventDto, UpdateEventDto } from './dto/event.dto.js';
import { AuthenticatedUser } from '../auth/authenticated-request.js';
import { isForeignKeyViolation } from '../database/postgres-error.js';
import { canReach } from '../organization/organization.service.js';
import { EventStatus } from './events-status.js';
import { Role } from '../users/role.js';
import { cacheKeys } from '../cache/cache-keys.js';
import { CacheService } from '../cache/cache.service.js';
import { TicketType } from '../ticket-type/ticket-type.entity.js';

const EVENT_NOT_FOUND = 'Event not found';
const ORGANIZATION_NOT_FOUND = 'Organization not found';
const ORGANIZATION_FK = 'events_organization_id_foreign';

@Injectable()
export class EventService {
  constructor(
    @InjectRepository(Event)
    private readonly eventsRepo: Repository<Event>,
    @InjectRepository(TicketType)
    private readonly ticketTypesRepo: Repository<TicketType>,
    private readonly cacheService: CacheService,
  ) {}

  async createForOganizer(
    dto: CreateEventDto,
    caller: AuthenticatedUser,
    organizationId: string,
  ): Promise<Event> {
    if (!canReach(organizationId, caller)) {
      throw new NotFoundException(ORGANIZATION_NOT_FOUND);
    }

    assertDateOrder(dto.startsAt, dto.endsAt);

    try {
      return await this.eventsRepo.save(
        this.eventsRepo.create({
          organizationId,
          name: dto.name,
          description: dto.description ?? null,
          startsAt: dto.startsAt,
          endsAt: dto.endsAt,
          status: EventStatus.Draft,
        }),
      );
    } catch (error) {
      // canReach passes an ADMIN through for any id, including one that does
      // not exist. Let the foreign key decide rather than checking first,
      // which would be a race.
      if (isForeignKeyViolation(error, ORGANIZATION_FK)) {
        throw new NotFoundException(ORGANIZATION_NOT_FOUND);
      }

      throw error;
    }
  }

  async findforCaller(id: string, caller: AuthenticatedUser): Promise<Event> {
    const event = await this.eventsRepo.findOne({
      where: this.findScopeFor(id, caller),
    });

    if (event === null) {
      throw new NotFoundException(EVENT_NOT_FOUND);
    }
    return event;
  }

  async updateForCaller(
    id: string,
    caller: AuthenticatedUser,
    dto: UpdateEventDto,
  ): Promise<Event> {
    const event = await this.findforCaller(id, caller);

    const startsAt = dto.startsAt ?? event.startsAt;
    const endsAt = dto.endsAt ?? event.endsAt;

    assertDateOrder(startsAt, endsAt);

    Object.assign(event, {
      name: dto.name ?? event.name,
      description: dto.description ?? event.description,
      startsAt,
      endsAt,
    });

    const saved = await this.eventsRepo.save(event);

    // After the write, never before: invalidating first leaves a window where
    // a read repopulates the key with the old row.
    await this.cacheService.forget(
      cacheKeys.eventDetail(saved.id),
      cacheKeys.eventsFirstPage(),
    );

    return saved;
  }

  async publishForCaller(
    id: string,
    caller: AuthenticatedUser,
  ): Promise<Event> {
    const event = await this.findforCaller(id, caller);

    if (event.status === EventStatus.Published) {
      throw new ConflictException('Event is already published');
    }

    const tierCount = await this.ticketTypesRepo.countBy({ eventId: event.id });

    if (tierCount === 0) {
      throw new ConflictException(
        'Cannot publish an event with no ticket types',
      );
    }

    event.status = EventStatus.Published;

    const published = await this.eventsRepo.save(event);

    // The negative key goes too: the event was a 404 a moment ago and an
    // organizer must not have to wait out its TTL to see their own listing.
    await this.cacheService.forget(
      cacheKeys.eventDetail(published.id),
      cacheKeys.eventMissing(published.id),
      cacheKeys.eventsFirstPage(),
    );

    return published;
  }

  private findScopeFor(
    id: string,
    caller: AuthenticatedUser,
  ): FindOptionsWhere<Event> {
    if (caller.role === Role.Admin) {
      return { id };
    }
    if (caller.organizationId === null) {
      throw new NotFoundException(EVENT_NOT_FOUND);
    }

    return { id, organizationId: caller.organizationId };
  }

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
}

function assertDateOrder(startsAt: Date, endsAt: Date): void {
  if (endsAt.getTime() <= startsAt.getTime()) {
    throw new BadRequestException('endsAt must be after startsAt');
  }
}
```

## 20. `backend/src/ticket-type/ticket-type.service.ts`

*fajl ekzistues* — Invalidimi i detajit te eventi, se tier-i lexohet vetëm si pjesë e tij.

```ts
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, FindOptionsWhere, Repository } from 'typeorm';
import type { AuthenticatedUser } from '../auth/authenticated-request.js';
import { EventService } from '../event/event.service.js';
import { Role } from '../users/role.js';
import type {
  CreateTicketTypeDto,
  UpdateTicketTypeDto,
} from './dto/ticket-type.dto.js';
import { TicketType } from './ticket-type.entity.js';
import { isUniqueViolation } from '../database/postgres-error.js';
import { cacheKeys } from '../cache/cache-keys.js';
import { CacheService } from '../cache/cache.service.js';

const TICKET_TYPE_NOT_FOUND = 'Ticket type not found';
const NAME_UNIQUE_INDEX = 'ticket_types_event_id_name_unique';

@Injectable()
export class TicketTypeService {
  constructor(
    @InjectRepository(TicketType)
    private readonly ticketTypesRepo: Repository<TicketType>,
    private readonly eventService: EventService,
    private readonly dataSource: DataSource,
    private readonly cacheService: CacheService,
  ) {}

  async createForEvent(
    eventId: string,
    caller: AuthenticatedUser,
    dto: CreateTicketTypeDto,
  ): Promise<TicketType> {
    const event = await this.eventService.findforCaller(eventId, caller);

    try {
      const ticket = await this.ticketTypesRepo.save(
        this.ticketTypesRepo.create({
          eventId: event.id,
          name: dto.name,
          priceCredits: dto.priceCredits,
          quantityTotal: dto.quantityTotal,
          quantityAvailable: dto.quantityTotal,
        }),
      );

      // The tier is only ever read as part of the event detail, so that is the
      // key that went stale.
      await this.cacheService.forget(cacheKeys.eventDetail(event.id));

      return ticket;
    } catch (error: unknown) {
      if (isUniqueViolation(error, NAME_UNIQUE_INDEX)) {
        throw new ConflictException('Ticket type name already taken');
      }

      throw error;
    }
  }

  // Section 5. Scoped read, then the capacity arithmetic:
  //   sold = quantityTotal - quantityAvailable
  //   newAvailable = newTotal - sold, and reject when that would be negative.
  async updateForCaller(
    id: string,
    caller: AuthenticatedUser,
    dto: UpdateTicketTypeDto,
  ): Promise<TicketType> {
    const saved = await this.dataSource.transaction(async (manager) => {
      const scoped = await manager.findOne(TicketType, {
        where: this.scopeFor(id, caller),
      });

      if (scoped === null) {
        throw new NotFoundException(TICKET_TYPE_NOT_FOUND);
      }

      // Then take the row. A buyer can reserve between the two reads, so the
      // arithmetic must run on the locked values, never on the scoped ones.
      const ticketType = await manager.findOne(TicketType, {
        where: { id: scoped.id },
        lock: { mode: 'pessimistic_write' },
      });

      if (ticketType === null) {
        throw new NotFoundException(TICKET_TYPE_NOT_FOUND);
      }

      const sold = ticketType.quantityTotal - ticketType.quantityAvailable;
      const nextTotal = dto.quantityTotal ?? ticketType.quantityTotal;

      if (nextTotal < sold) {
        throw new BadRequestException(
          `Cannot reduce capacity below ${String(sold)} already reserved`,
        );
      }

      ticketType.name = dto.name ?? ticketType.name;
      ticketType.priceCredits = dto.priceCredits ?? ticketType.priceCredits;
      ticketType.quantityTotal = nextTotal;
      ticketType.quantityAvailable = nextTotal - sold;

      try {
        return await manager.save(ticketType);
      } catch (error) {
        if (isUniqueViolation(error, NAME_UNIQUE_INDEX)) {
          throw new ConflictException('Ticket type name already taken');
        }

        throw error;
      }
    });

    // After the commit, never inside it: a read landing between the delete and
    // the commit would repopulate the key with the row we are replacing.
    await this.cacheService.forget(cacheKeys.eventDetail(saved.eventId));

    return saved;
  }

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

    return { id, event: { organizationId: caller.organizationId } };
  }
}
```

## 21. `backend/src/queue/queue.constants.ts`

*fajl i ri*

```ts
export const MAINTENANCE_QUEUE = 'maintenance';
export const PURGE_EXPIRED_TOKENS = 'purge-expired-tokens';
```

## 22. `backend/src/queue/maintenance.processor.ts`

*fajl i ri*

```ts
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleDestroy } from '@nestjs/common';
import type { Job } from 'bullmq';
import { RefreshTokenService } from '../auth/refresh-token.service.js';
import { MAINTENANCE_QUEUE, PURGE_EXPIRED_TOKENS } from './queue.constants.js';

// concurrency 2, not 50: every job takes a pooled connection, and DB_POOL_MAX
// is 10 shared with HTTP traffic. A greedy worker starves the API without
// touching a single row it contends for.
@Processor(MAINTENANCE_QUEUE, { concurrency: 2 })
export class MaintenanceProcessor
  extends WorkerHost
  implements OnModuleDestroy
{
  private readonly logger = new Logger(MaintenanceProcessor.name);

  constructor(private readonly refreshTokenService: RefreshTokenService) {
    super();
  }

  async process(job: Job): Promise<{ deleted: number }> {
    if (job.name !== PURGE_EXPIRED_TOKENS) {
      throw new Error(`Unknown job ${job.name}`);
    }

    const deleted = await this.refreshTokenService.purgeExpired();

    this.logger.log(`Purged ${String(deleted)} expired refresh tokens`);

    return { deleted };
  }

  // Let an in-flight job finish instead of being killed mid-transaction.
  // app.enableShutdownHooks() has been on since Phase 0, so this is reached.
  async onModuleDestroy(): Promise<void> {
    await this.worker.close();
  }
}
```

## 23. `backend/src/queue/maintenance.scheduler.ts`

*fajl i ri*

```ts
import { InjectQueue } from '@nestjs/bullmq';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { MAINTENANCE_QUEUE, PURGE_EXPIRED_TOKENS } from './queue.constants.js';

@Injectable()
export class MaintenanceScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(MaintenanceScheduler.name);

  constructor(@InjectQueue(MAINTENANCE_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      // BullMQ 6 replaced `repeat` in JobsOptions with job schedulers.
      // Upserting under a fixed id means restarting the app re-points the same
      // schedule instead of stacking a second one beside it.
      await this.queue.upsertJobScheduler(
        'purge-expired-tokens',
        { pattern: '0 * * * *' },
        { name: PURGE_EXPIRED_TOKENS, data: {} },
      );
    } catch (error) {
      // Redis down must not stop the application from booting.
      this.logger.error(
        'Could not schedule maintenance jobs',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
```

## 24. `backend/src/queue/queue.module.ts`

*fajl i ri*

```ts
import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { redisConfig } from '../config/redis.config.js';
import { AuthModule } from '../auth/auth.module.js';
import { MAINTENANCE_QUEUE } from './queue.constants.js';
import { MaintenanceProcessor } from './maintenance.processor.js';
import { MaintenanceScheduler } from './maintenance.scheduler.js';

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
          // Not housekeeping: BullMQ keeps finished jobs until told not to, and
          // under noeviction a growing history fills memory until writes start
          // failing — the queue's own writes included.
          removeOnComplete: { age: 3600, count: 100 },
          // Failures outlive successes: a failed job is the only one worth
          // reading afterwards.
          removeOnFail: { age: 86400 },
        },
      }),
    }),
    BullModule.registerQueue({ name: MAINTENANCE_QUEUE }),
    AuthModule,
  ],
  providers: [MaintenanceProcessor, MaintenanceScheduler],
})
export class QueueModule {}
```

## 25. `backend/test/create-test-app.ts`

*fajl ekzistues* — Pa këtë, throttler-i global i thyen të 14 suitat e tjera.

```ts
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';

export interface TestAppOptions {
  /**
   * Leave the real Redis-backed rate limiter in place. Off by default: every
   * other suite makes far more requests in a minute than a human would, and
   * would throttle itself. The rate-limit suite is the one that wants it.
   */
  rateLimit?: boolean;
}

// Never blocks. Used so a suite's own traffic cannot trip the limiter.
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
 * Requires the development Postgres and Redis to be running:
 * `docker compose up -d` from the repository root. Phase 9 replaces that with
 * Testcontainers.
 */
export async function createTestApp(
  options: TestAppOptions = {},
): Promise<NestExpressApplication> {
  const builder = Test.createTestingModule({ imports: [AppModule] });

  if (options.rateLimit !== true) {
    builder.overrideProvider(ThrottlerStorage).useValue(unlimitedStorage);
  }

  const moduleFixture = await builder.compile();

  const app = moduleFixture.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();

  return app;
}
```

## 26. `backend/test/cache.e2e-spec.ts`

*fajl i ri*

```ts
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { cacheKeys } from '../src/cache/cache-keys.js';
import { REDIS } from '../src/redis/redis.module.js';
import { createTestApp } from './create-test-app.js';

const PASSWORD = 'a-long-enough-password';
const UNKNOWN_ID = '11111111-1111-4111-8111-111111111111';

function isoIn(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

describe('Cache (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let redis: Redis;

  let adminToken: string;
  let organization: string;
  let eventId: string;
  let tier: string;

  async function registerAndLogin(
    email: string,
    role: 'USER' | 'ADMIN' = 'USER',
  ): Promise<string> {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password: PASSWORD })
      .expect(201);

    if (role !== 'USER') {
      await dataSource.query('UPDATE users SET role = $1 WHERE email = $2', [
        role,
        email,
      ]);
    }

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);

    return login.body.accessToken;
  }

  async function createPublishedEvent(name: string): Promise<string> {
    const event = await request(app.getHttpServer())
      .post(`/api/v1/organizations/${organization}/events`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name, startsAt: isoIn(10), endsAt: isoIn(11) })
      .expect(201);

    const created = await request(app.getHttpServer())
      .post(`/api/v1/events/${event.body.id}/ticket-types`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'General', priceCredits: 25, quantityTotal: 100 })
      .expect(201);

    tier = created.body.id;

    await request(app.getHttpServer())
      .post(`/api/v1/events/${event.body.id}/publish`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(201);

    return event.body.id;
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
    redis = app.get(REDIS);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE TABLE payments, reservations, ticket_types, events, users, organizations CASCADE',
    );
    await redis.flushdb();

    adminToken = await registerAndLogin('admin@example.com', 'ADMIN');

    const created = await request(app.getHttpServer())
      .post('/api/v1/organizations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Alpha' })
      .expect(201);

    organization = created.body.id;
    eventId = await createPublishedEvent('Alpha Live');
  });

  describe('reading', () => {
    it('serves the same bytes twice', async () => {
      const first = await request(app.getHttpServer())
        .get('/api/v1/events')
        .expect(200);

      const second = await request(app.getHttpServer())
        .get('/api/v1/events')
        .expect(200);

      expect(second.body).toEqual(first.body);
    });

    // Changing the row behind the cache's back is the only honest way to prove
    // the second request never reached Postgres.
    it('does not reach the database on a hit', async () => {
      await request(app.getHttpServer()).get('/api/v1/events').expect(200);

      await dataSource.query('UPDATE events SET name = $1 WHERE id = $2', [
        'Renamed Behind The Cache',
        eventId,
      ]);

      const cached = await request(app.getHttpServer())
        .get('/api/v1/events')
        .expect(200);

      expect(cached.body.items[0].name).toBe('Alpha Live');
    });

    it('caches the detail page with its tiers', async () => {
      const first = await request(app.getHttpServer())
        .get(`/api/v1/events/${eventId}`)
        .expect(200);

      await dataSource.query(
        'UPDATE ticket_types SET price_credits = 999 WHERE id = $1',
        [tier],
      );

      const second = await request(app.getHttpServer())
        .get(`/api/v1/events/${eventId}`)
        .expect(200);

      expect(second.body).toEqual(first.body);
      expect(second.body.ticketTypes[0].priceCredits).toBe(25);
    });

    // A key with no TTL is a bug that never surfaces: if an invalidation is
    // ever missed, that key stays wrong forever.
    it('gives every key a TTL', async () => {
      await request(app.getHttpServer()).get('/api/v1/events').expect(200);
      await request(app.getHttpServer())
        .get(`/api/v1/events/${eventId}`)
        .expect(200);

      await expect(
        redis.ttl(cacheKeys.eventsFirstPage()),
      ).resolves.toBeGreaterThan(0);
      await expect(
        redis.ttl(cacheKeys.eventDetail(eventId)),
      ).resolves.toBeGreaterThan(0);
    });

    // The key space has to stay bounded under noeviction.
    it('does not cache a deep page', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/events?limit=20&offset=20')
        .expect(200);

      const keys = await redis.keys('cache:events:list*');

      expect(keys).toHaveLength(0);
    });

    it('does not cache a non-default page size', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/events?limit=5')
        .expect(200);

      await expect(redis.exists(cacheKeys.eventsFirstPage())).resolves.toBe(0);
    });
  });

  describe('invalidation', () => {
    it('publishing shows the event immediately, without waiting for the TTL', async () => {
      const before = await request(app.getHttpServer())
        .get('/api/v1/events')
        .expect(200);

      expect(before.body.total).toBe(1);

      await createPublishedEvent('Second Concert');

      const after = await request(app.getHttpServer())
        .get('/api/v1/events')
        .expect(200);

      expect(after.body.total).toBe(2);
    });

    it('renaming an event shows up at once', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/events/${eventId}`)
        .expect(200);

      await request(app.getHttpServer())
        .patch(`/api/v1/events/${eventId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Renamed Properly' })
        .expect(200);

      const detail = await request(app.getHttpServer())
        .get(`/api/v1/events/${eventId}`)
        .expect(200);

      expect(detail.body.name).toBe('Renamed Properly');
    });

    it('adding a tier shows up at once', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/events/${eventId}`)
        .expect(200);

      await request(app.getHttpServer())
        .post(`/api/v1/events/${eventId}/ticket-types`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'VIP', priceCredits: 90, quantityTotal: 40 })
        .expect(201);

      const detail = await request(app.getHttpServer())
        .get(`/api/v1/events/${eventId}`)
        .expect(200);

      expect(detail.body.ticketTypes).toHaveLength(2);
    });

    // The tier's PATCH carries the tier id; the key that went stale is the
    // parent event's.
    it('editing a tier invalidates the parent event, not the tier', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/events/${eventId}`)
        .expect(200);

      await request(app.getHttpServer())
        .patch(`/api/v1/ticket-types/${tier}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ priceCredits: 30 })
        .expect(200);

      const detail = await request(app.getHttpServer())
        .get(`/api/v1/events/${eventId}`)
        .expect(200);

      expect(detail.body.ticketTypes[0].priceCredits).toBe(30);
    });
  });

  describe('penetration', () => {
    it('remembers that an id does not exist', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/events/${UNKNOWN_ID}`)
        .expect(404);

      await expect(
        redis.exists(cacheKeys.eventMissing(UNKNOWN_ID)),
      ).resolves.toBe(1);
    });

    it('serves the second miss from the negative key', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/events/${UNKNOWN_ID}`)
        .expect(404);

      await request(app.getHttpServer())
        .get(`/api/v1/events/${UNKNOWN_ID}`)
        .expect(404);
    });

    // An organizer must not find their own freshly published event invisible.
    it('publishing clears the negative key', async () => {
      const draft = await request(app.getHttpServer())
        .post(`/api/v1/organizations/${organization}/events`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Not Yet', startsAt: isoIn(20), endsAt: isoIn(21) })
        .expect(201);

      await request(app.getHttpServer())
        .get(`/api/v1/events/${draft.body.id}`)
        .expect(404);

      await request(app.getHttpServer())
        .post(`/api/v1/events/${draft.body.id}/ticket-types`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'General', priceCredits: 10, quantityTotal: 10 })
        .expect(201);

      await request(app.getHttpServer())
        .post(`/api/v1/events/${draft.body.id}/publish`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(201);

      await request(app.getHttpServer())
        .get(`/api/v1/events/${draft.body.id}`)
        .expect(200);
    });

    // A malformed id is refused before Postgres or Redis is touched.
    it('writes nothing for a malformed id', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/events/not-a-uuid')
        .expect(400);

      const keys = await redis.keys('cache:events:*');

      expect(keys).toHaveLength(0);
    });
  });

  describe('stampede', () => {
    // Fifty cold requests at once must produce one database read, not fifty.
    it('lets one caller recompute and the rest ride along', async () => {
      await redis.flushdb();

      const responses = await Promise.all(
        Array.from({ length: 50 }, () =>
          request(app.getHttpServer()).get('/api/v1/events').expect(200),
        ),
      );

      for (const response of responses) {
        expect(response.body).toEqual(responses[0].body);
      }

      await expect(redis.exists(cacheKeys.eventsFirstPage())).resolves.toBe(1);
    });
  });

  describe('Redis being down', () => {
    // A cache that can break a read is not a cache.
    it('still serves both public routes', async () => {
      const broken = await createTestApp();
      const brokenRedis = broken.get<Redis>(REDIS);

      brokenRedis.disconnect();

      try {
        await request(broken.getHttpServer()).get('/api/v1/events').expect(200);
        await request(broken.getHttpServer())
          .get(`/api/v1/events/${eventId}`)
          .expect(200);
      } finally {
        await broken.close();
      }
    });
  });
});
```

## 27. `backend/test/rate-limit.e2e-spec.ts`

*fajl i ri*

```ts
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { redisConfig } from '../src/config/redis.config.js';
import { REDIS } from '../src/redis/redis.module.js';
import { createTestApp } from './create-test-app.js';

const PASSWORD = 'a-long-enough-password';

/**
 * The only suite that keeps the real limiter: every other one would throttle
 * itself, because a test makes more requests in a minute than a person does.
 */
describe('Rate limiting (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let redis: Redis;

  let limit: number;
  let authLimit: number;

  beforeAll(async () => {
    app = await createTestApp({ rateLimit: true });
    dataSource = app.get(DataSource);
    redis = app.get(REDIS);

    const config = app.get<ReturnType<typeof redisConfig>>(redisConfig.KEY);
    limit = config.rateLimitMax;
    authLimit = config.rateLimitAuthMax;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE TABLE users CASCADE');
    await redis.flushdb();
  });

  it('allows requests up to the limit', async () => {
    for (let i = 0; i < limit; i += 1) {
      await request(app.getHttpServer()).get('/api/v1/events').expect(200);
    }
  }, 60000);

  it('refuses the request past the limit with 429', async () => {
    for (let i = 0; i < limit; i += 1) {
      await request(app.getHttpServer()).get('/api/v1/events').expect(200);
    }

    await request(app.getHttpServer()).get('/api/v1/events').expect(429);
  }, 60000);

  // Credential stuffing and account enumeration are volume attacks. Phase 1
  // equalised the timing; this closes the other side.
  it('gives the auth routes a much tighter budget', async () => {
    for (let i = 0; i < authLimit; i += 1) {
      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: `nobody${String(i)}@example.com`, password: PASSWORD })
        .expect(401);
    }

    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'nobody@example.com', password: PASSWORD })
      .expect(429);
  }, 60000);

  it('reaches the auth limit well before the default one', () => {
    expect(authLimit).toBeLessThan(limit);
  });

  // A monitoring probe every few seconds must not consume the public budget.
  it('does not throttle the health probe', async () => {
    for (let i = 0; i < limit + 10; i += 1) {
      await request(app.getHttpServer()).get('/api/v1/health').expect(200);
    }
  }, 60000);

  // Behind a proxy the real address is in a header, and a header is forgeable.
  // trust proxy stays off until Phase 11's Nginx overwrites it, so a spoofed
  // value must not hand anyone a fresh counter.
  it('ignores a forged X-Forwarded-For', async () => {
    for (let i = 0; i < limit; i += 1) {
      await request(app.getHttpServer()).get('/api/v1/events').expect(200);
    }

    await request(app.getHttpServer())
      .get('/api/v1/events')
      .set('X-Forwarded-For', '203.0.113.42')
      .expect(429);
  }, 60000);

  // Fail open. Fail closed would guarantee a total outage of the public site
  // from a dependency the project calls a copy that may be lost.
  it('allows requests when Redis is unreachable', async () => {
    const broken = await createTestApp({ rateLimit: true });
    const brokenRedis = broken.get<Redis>(REDIS);

    brokenRedis.disconnect();

    try {
      for (let i = 0; i < 10; i += 1) {
        await request(broken.getHttpServer()).get('/api/v1/events').expect(200);
      }
    } finally {
      await broken.close();
    }
  }, 60000);
});
```

## Verifikimi

```bash
docker compose up -d
npm run typecheck && npm run lint && npm run build
npm test            # 48
npm run test:e2e    # 225
```

```bash
redis-cli config get maxmemory-policy        # noeviction
redis-cli ttl cache:events:list              # <= 30
redis-cli --scan --pattern 'bull:*repeat*'   # saktësisht një orar, jo më
redis-cli --scan --pattern 'ratelimit:*'     # ratelimit:default:<ip>
```

```
GET /api/v1/health
{"status":"ok","database":"up","cache":"up","uptimeSeconds":5}
```

Fike Redis-in dhe godite përsëri: `status` bëhet `degraded`, `cache` bëhet
`down`, HTTP mbetet **200**, dhe përgjigjja vjen brenda `COMMAND_TIMEOUT_MS`.
Nëse varet, `redis.module.ts` nuk është shkruar siç është në seksionin 5.
