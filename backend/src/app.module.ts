import { Module, ValidationPipe } from '@nestjs/common';
import { ConfigModule, ConfigType } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_PIPE, Reflector } from '@nestjs/core';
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
import { RedisModule } from './redis/redis.module.js';
import { CacheModule } from './cache/cache.module.js';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { redisConfig } from './config/redis.config.js';
import { RateLimitModule } from './rate-limit/rate-limit.module.js';
import { STRICT_RATE_LIMIT } from './rate-limit/strict-rate-limit.decorator.js';
import { RedisThrottlerStorage } from './rate-limit/redis-throttler.storage.js';
import { QueueModule } from './queue/queue.module.js';
import { kafkaConfig } from './config/kafka.config.js';
import { SalesModule } from './sales/sales.module.js';
import { mailConfig } from './config/mail.config.js';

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
    QueueModule,
    DatabaseModule,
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
export class AppModule { }
