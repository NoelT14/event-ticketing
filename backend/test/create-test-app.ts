import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { OutboxScheduler } from '../src/outbox/outbox.scheduler.js';
import { ReservationExpiryScheduler } from '../src/reservation/reservation-expiry.scheduler.js';

export interface TestAppOptions {
  // Keep the real Redis-backed limiter. Only the rate-limit suite wants it.
  rateLimit?: boolean;
  sweep?: boolean;
  // Off by default: suites call OutboxRelay.publishBatch() themselves.
  relay?: boolean;
}

// Never blocks, so a suite's own traffic cannot trip the limiter.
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

  if (options.sweep !== true) {
    builder.overrideProvider(ReservationExpiryScheduler).useValue({});
  }

  if (options.relay !== true) {
    builder.overrideProvider(OutboxScheduler).useValue({});
  }

  if (options.rateLimit !== true) {
    builder.overrideProvider(ThrottlerStorage).useValue(unlimitedStorage);
  }

  const moduleFixture = await builder.compile();

  const app = moduleFixture.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();

  return app;
}
