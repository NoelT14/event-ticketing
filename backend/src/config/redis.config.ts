import { registerAs } from '@nestjs/config';
import { requiredEnv } from './required-env.js';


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
