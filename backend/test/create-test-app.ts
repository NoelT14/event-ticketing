import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { appConfig } from '../src/config/app.config.js';
import { kafkaConfig } from '../src/config/kafka.config.js';
import { OutboxScheduler } from '../src/outbox/outbox.scheduler.js';
import { ReservationExpiryScheduler } from '../src/reservation/reservation-expiry.scheduler.js';
import { TEST_NAMESPACE_PREFIX } from './support/kafka.js';

export interface TestAppOptions {
  // Keep the real Redis-backed limiter. Only the rate-limit suite wants it.
  rateLimit?: boolean;
  sweep?: boolean;
  // Off by default: suites call OutboxRelay.publishBatch() themselves.
  relay?: boolean;
  // What TRUST_PROXY would be; unset means X-Forwarded-For is ignored, as in development.
  trustProxy?: string;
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
 * Its infrastructure is the throwaway set started by `test/global-setup.ts`.
 */
export async function createTestApp(
  options: TestAppOptions = {},
): Promise<NestExpressApplication> {
  const builder = Test.createTestingModule({ imports: [AppModule] });

  // Its own topics and groups: no message from another suite, the dev server or an earlier run.
  builder.overrideProvider(kafkaConfig.KEY).useFactory({
    factory: () => ({
      ...kafkaConfig(),
      namespace: `${TEST_NAMESPACE_PREFIX}${randomUUID()}.`,
    }),
  });

  if (options.sweep !== true) {
    builder.overrideProvider(ReservationExpiryScheduler).useValue({});
  }

  if (options.relay !== true) {
    builder.overrideProvider(OutboxScheduler).useValue({});
  }

  if (options.rateLimit !== true) {
    builder.overrideProvider(ThrottlerStorage).useValue(unlimitedStorage);
  }

  if (options.trustProxy !== undefined) {
    const trustProxy = options.trustProxy;
    builder.overrideProvider(appConfig.KEY).useFactory({
      factory: () => ({ ...appConfig(), trustProxy }),
    });
  }

  const moduleFixture = await builder.compile();

  const app = moduleFixture.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();

  return app;
}
