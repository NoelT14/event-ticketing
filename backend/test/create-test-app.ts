import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';

/**
 * Boots the real application the way `main.ts` does, so end-to-end tests
 * exercise the actual global prefix, body limits, pipe and filter rather than a
 * differently-configured stand-in.
 *
 * Requires the development Postgres to be running: `docker compose up -d` from
 * the repository root. Phase 9 replaces that with Testcontainers.
 */
export async function createTestApp(): Promise<NestExpressApplication> {
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleFixture.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();

  return app;
}
