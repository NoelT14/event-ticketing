import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { Redis } from 'ioredis';
import { redisConfig } from '../config/redis-config.js';
import { REDIS } from '../redis/redis.module.js';

const LOCK_MS = 5000;
const WAIT_STEP_MS = 25;
const WAIT_STEPS = 8;


const RELEASE = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end

return 0
`;



@Injectable()
export class CacheService {

    private readonly logger = new Logger(CacheService.name)

    constructor(
        @Inject(REDIS) private readonly redis: Redis,
        @Inject(redisConfig.KEY)
        private readonly config: ConfigType<typeof redisConfig>
    ) { }

    async read<T>(key: string): Promise<T | null> {
        try {
            const cached = await this.redis.get(key);
            console.log(cached);

            return cached === null ? null : (JSON.parse(cached) as T)
        }
        catch (error) {
            this.logger.error(
                `Cache read failed for ${key}`,
                this.stack(error)
            );
            return null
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

    async forget(...keys: string[]): Promise<void> {
        if (keys.length === 0) {
            return;
        }

        try {
            await this.redis.del(...keys);
        } catch (error) {
            this.logger.error(
                `Cache invalidation failed for ${keys.join(', ')}`,
                this.stack(error)
            );
        }
    }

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
        const token = await this.acquire(lockKey);
        if (token === null) {
            const refreshed = await this.waitFor<T>(key);

            if (refreshed !== null) {
                return refreshed;
            }
        }

        try {
            const value = await load();

            await this.write(key, value, ttlSeconds);
            return value;
        }
        finally {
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
