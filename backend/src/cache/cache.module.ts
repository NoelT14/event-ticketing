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
export class CacheModule { }
