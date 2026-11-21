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
