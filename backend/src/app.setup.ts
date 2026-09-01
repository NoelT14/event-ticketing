import cookieParser from 'cookie-parser';
import type { NestExpressApplication } from '@nestjs/platform-express';

// Leading slash required: Nest passes this straight to Express's use() when it
// mounts the not-found router, and Express 5 will not match a mount path
// without one.
export const API_PREFIX = '/api/v1';
export const MAX_BODY_SIZE = '100kb';

// Shared by main.ts and the e2e tests, so tests exercise the real config.
// The global pipe and filter are not here: they are DI providers in AppModule.
export function configureApp(app: NestExpressApplication): void {
  app.setGlobalPrefix(API_PREFIX);

  // Same as the Express default, stated so the limit is visible and tunable.
  app.useBodyParser('json', { limit: MAX_BODY_SIZE });
  app.useBodyParser('urlencoded', { limit: MAX_BODY_SIZE, extended: true });

  // Populates request.cookies, which the refresh token is read from.
  app.use(cookieParser());

  app.enableShutdownHooks();

  // No CORS: the Vite proxy and later Nginx keep the API same-origin, and CORS
  // only ever relaxes the same-origin policy.
}
