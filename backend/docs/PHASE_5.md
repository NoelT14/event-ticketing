# Faza 5 — Redis, Caching dhe BullMQ

Vetëm kodi. Versioni me leksionin dhe arsyetimin rri në git:
`git show HEAD:backend/docs/PHASE_5.md`.

# Slice 1 — Redis në Docker

## 1. `compose.yaml`

```yaml
  redis:
    image: redis:8-alpine
    container_name: event-ticketing-redis
    restart: unless-stopped
    # noeviction because BullMQ requires it: queue data is pending work, not
    # cache. Every cache key carries its own TTL instead.
    command: >
      redis-server
      --maxmemory 256mb
      --maxmemory-policy noeviction
      --appendonly yes
    ports:
      - '127.0.0.1:6379:6379'
    volumes:
      - redis-data:/data
    healthcheck:
      test: ['CMD', 'redis-cli', 'ping']
      interval: 5s
      timeout: 3s
      retries: 5

volumes:
  redis-data:
```

## 2. Mjedisi

```ts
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
RATE_LIMIT_WINDOW_SECONDS: number;

@Type(() => Number)
@IsInt()
@Min(1)
RATE_LIMIT_MAX: number;
```
```ts
import { registerAs } from '@nestjs/config';
import { requiredEnv } from './required-env.js';

export const redisConfig = registerAs('redis', () => ({
  host: requiredEnv('REDIS_HOST'),
  port: Number(requiredEnv('REDIS_PORT')),
  cacheTtlSeconds: Number(requiredEnv('CACHE_TTL_SECONDS')),
  rateLimitWindowSeconds: Number(requiredEnv('RATE_LIMIT_WINDOW_SECONDS')),
  rateLimitMax: Number(requiredEnv('RATE_LIMIT_MAX')),
}));
```
```
REDIS_HOST=localhost
REDIS_PORT=6379
CACHE_TTL_SECONDS=30
RATE_LIMIT_WINDOW_SECONDS=60
RATE_LIMIT_MAX=120
```

## 3. `src/redis/redis.module.ts`

```ts
import { Global, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import Redis from 'ioredis';
import { redisConfig } from '../config/redis.config.js';

export const REDIS = 'REDIS_CLIENT';

// Global because the cache and the queues both need the same client, and a
// second connection pool for the same server is waste.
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
          // BullMQ requires null: it blocks on reads, and a retry cap would
          // abort a legitimately long block.
          maxRetriesPerRequest: null,
          enableReadyCheck: true,
        }),
    },
  ],
  exports: [REDIS],
})
export class RedisModule implements OnApplicationShutdown {
  private readonly logger = new Logger(RedisModule.name);

  async onApplicationShutdown(): Promise<void> {
    this.logger.log('Closing Redis connection');
  }
}
```

## 4. Health check

```ts
async check(): Promise<HealthResponse> {
  const [database, cache] = await Promise.all([
    this.checkDatabase(),
    this.checkRedis(),
  ]);

  return { status: database && cache ? 'ok' : 'degraded', database, cache };
}

private async checkRedis(): Promise<boolean> {
  try {
    return (await this.redis.ping()) === 'PONG';
  } catch {
    return false;
  }
}
```

# Slice 2 — Rate limiting

## 2. Algoritmi

```lua
-- KEYS[1] = counter key, ARGV[1] = window in milliseconds
local hits = redis.call('INCR', KEYS[1])

if hits == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end

return { hits, redis.call('PTTL', KEYS[1]) }
```

## 3. Ruajtja

```ts
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(redisConfig.KEY)
    private readonly config: ConfigType<typeof redisConfig>,
  ) {}

  async increment(key: string, ttl: number): Promise<ThrottlerStorageRecord> {
    const [hits, ttlMs] = (await this.redis.eval(
      INCREMENT_SCRIPT,
      1,
      `ratelimit:${key}`,
      String(ttl * 1000),
    )) as [number, number];

    return {
      totalHits: hits,
      timeToExpire: Math.ceil(ttlMs / 1000),
      isBlocked: hits > this.config.rateLimitMax,
      timeToBlockExpire: Math.ceil(ttlMs / 1000),
    };
  }
}
```

# Slice 3 — Cache-aside

## 1. `src/cache/cache.service.ts`

```ts
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type Redis from 'ioredis';
import { redisConfig } from '../config/redis.config.js';
import { REDIS } from '../redis/redis.module.js';

@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(redisConfig.KEY)
    private readonly config: ConfigType<typeof redisConfig>,
  ) {}

  // Every miss and every Redis failure falls through to `load`. A cache that
  // can break a read is not a cache.
  async wrap<T>(
    key: string,
    load: () => Promise<T>,
    ttlSeconds = this.config.cacheTtlSeconds,
  ): Promise<T> {
    try {
      const cached = await this.redis.get(key);

      if (cached !== null) {
        return JSON.parse(cached) as T;
      }
    } catch (error) {
      this.logger.error(`Cache read failed for ${key}`, error);
    }

    const value = await load();

    try {
      // EX is not optional: a key without a TTL is a bug that never surfaces.
      await this.redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (error) {
      this.logger.error(`Cache write failed for ${key}`, error);
    }

    return value;
  }

  async forget(...keys: string[]): Promise<void> {
    if (keys.length === 0) {
      return;
    }

    try {
      await this.redis.del(...keys);
    } catch (error) {
      // Worth knowing about: the TTL is now the only thing fixing this key.
      this.logger.error(`Cache invalidation failed for ${keys.join(', ')}`, error);
    }
  }
}
```

## 2. Dizajni i çelësave

```ts
export const cacheKeys = {
  // Only offset 0: see the note below.
  eventsFirstPage: (limit: number): string => `cache:events:list:${limit}`,
  eventDetail: (id: string): string => `cache:events:${id}`,
  eventMissing: (id: string): string => `cache:events:${id}:missing`,
} as const;
```
```ts
// In EventService.listPublished
if (offset !== 0) {
  return this.queryPublished(limit, offset);
}

return this.cacheService.wrap(cacheKeys.eventsFirstPage(limit), () =>
  this.queryPublished(limit, offset),
);
```

# Slice 4 — Invalidimi

## 3. Kodi

```ts
// In EventService.publishForCaller, after the save
await this.cacheService.forget(
  cacheKeys.eventDetail(event.id),
  cacheKeys.eventMissing(event.id),
  cacheKeys.eventsFirstPage(DEFAULT_PAGE_SIZE),
);
```
```ts
const published = await this.dataSource.transaction(...);

await this.cacheService.forget(...);

return published;
```

# Slice 5 — Stampede dhe penetration

## 1. Single-flight

```ts
async wrapSingleFlight<T>(
  key: string,
  load: () => Promise<T>,
  ttlSeconds: number,
): Promise<T> {
  const cached = await this.read<T>(key);

  if (cached !== null) {
    return cached;
  }

  // NX: exactly one winner. PX: a crashed winner cannot hold it forever.
  const won = await this.redis.set(`${key}:lock`, '1', 'PX', LOCK_MS, 'NX');

  if (won === null) {
    // Someone else is already recomputing. Give them a moment.
    const refreshed = await this.waitForKey<T>(key);

    if (refreshed !== null) {
      return refreshed;
    }
    // They were too slow or they died. One extra query is not a disaster.
  }

  const value = await load();

  await this.write(key, value, ttlSeconds);
  await this.redis.del(`${key}:lock`);

  return value;
}
```

## 2. Negative caching

```ts
async findPublishedById(id: string): Promise<Event> {
  const missing = await this.cacheService.exists(cacheKeys.eventMissing(id));

  if (missing) {
    throw new NotFoundException(EVENT_NOT_FOUND);
  }

  const event = await this.cacheService.wrap(
    cacheKeys.eventDetail(id),
    () => this.queryPublished(id),
    this.config.detailTtlSeconds,
  );

  if (event === null) {
    // Short TTL: a freshly published event must not stay invisible.
    await this.cacheService.remember(cacheKeys.eventMissing(id), MISSING_TTL);

    throw new NotFoundException(EVENT_NOT_FOUND);
  }

  return event;
}
```

# Slice 6 — BullMQ

## 2. Wiring

```ts
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [redisConfig.KEY],
      useFactory: (config: ConfigType<typeof redisConfig>) => ({
        connection: { host: config.host, port: config.port },
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 1000 },
          // Without these, Redis fills with the history of every job ever run.
          removeOnComplete: { age: 3600, count: 100 },
          removeOnFail: { age: 86400 },
        },
      }),
    }),
  ],
})
export class QueueModule {}
```

## 3. Prodhuesi

```ts
await this.cleanupQueue.add(
  'purge-expired-tokens',
  {},
  {
    // A deterministic jobId makes a second add a no-op while the first is known.
    jobId: `purge:${dayStamp()}`,
    repeat: { pattern: '0 * * * *' },
  },
);
```

## 4. Worker-i, dhe fikja e qetë

```ts
@Processor('cleanup')
export class CleanupProcessor extends WorkerHost implements OnModuleDestroy {
  private readonly logger = new Logger(CleanupProcessor.name);

  constructor(private readonly refreshTokenService: RefreshTokenService) {
    super();
  }

  async process(job: Job): Promise<{ deleted: number }> {
    const deleted = await this.refreshTokenService.purgeExpired();

    this.logger.log(`Purged ${String(deleted)} expired refresh tokens`);

    return { deleted };
  }

  // Let an in-flight job finish instead of being killed mid-transaction.
  async onModuleDestroy(): Promise<void> {
    await this.worker.close();
  }
}
```

## 5. Puna

```ts
// In RefreshTokenService
async purgeExpired(): Promise<number> {
  const { affected } = await this.refreshTokensRepo
    .createQueryBuilder()
    .delete()
    .where('expires_at < now()')
    .execute();

  return affected ?? 0;
}
```

# Regjistrimi i zbatimit

## Katër gjetje gjatë zbatimit

```ts
type ThrottlerRecord = Awaited<ReturnType<ThrottlerStorage['increment']>>;
```

## Verifikuar në një aplikacion që punon

```
GET /api/v1/health
{"status":"ok","database":"up","cache":"up","uptimeSeconds":5}

X-RateLimit-Limit: 120 · X-RateLimit-Remaining: 118 · X-RateLimit-Reset: 53

redis-cli config get maxmemory-policy  →  noeviction
redis-cli ttl cache:events:list        →  23
redis-cli --scan 'bull:maintenance:*'  →  repeat:purge-expired-tokens
```
