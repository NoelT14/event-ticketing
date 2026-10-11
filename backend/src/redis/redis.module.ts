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


export const REDIS = 'REDIS_CLIENT'

const COMMAND_TIMEOUT_MS = 200;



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
    constructor(@Inject(REDIS) private readonly redis: Redis) { }

    async onApplicationShutdown(): Promise<void> {
        this.logger.log('Closing Redis connection');

        try {
            await this.redis.quit();
        } catch {
            this.redis.disconnect();
        }
    }
}
