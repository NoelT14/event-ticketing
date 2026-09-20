import { Module, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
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

      load: [appConfig, databaseConfig, authConfig],
      validate: validateEnv,
    }),
    DatabaseModule,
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
  ],
})
export class AppModule {}
