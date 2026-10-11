import { Module } from '@nestjs/common';
import { RedisThrottlerStorage } from '../redis/redis-throttler.storage.js';

// A module of its own so ThrottlerModule.forRootAsync can import it without
// depending on the module that registers the throttler.
@Module({
    providers: [RedisThrottlerStorage],
    exports: [RedisThrottlerStorage],
})
export class RateLimitModule { }
