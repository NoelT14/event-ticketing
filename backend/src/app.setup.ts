import type { NestExpressApplication } from '@nestjs/platform-express';

// Leading slash is required. Nest hands this string straight to Express's
// `use()` when it mounts the not-found router (RoutesResolver
// .registerNotFoundHandler), and Express 5 will not match a mount path
// without one. Without the slash, unmatched routes fall through to
// Express's default HTML error page instead of our JSON envelope.
export const API_PREFIX = '/api/v1';
export const MAX_BODY_SIZE = '100kb';

/**
 * Everything that shapes the running application but does not belong in a
 * module. Shared by `main.ts` and the end-to-end tests so the tests exercise
 * the real routing and limits instead of a differently-configured app.
 *
 * The global pipe and filter are NOT here: they are DI providers declared in
 * AppModule, so they apply automatically wherever the module is loaded.
 */
export function configureApp(app: NestExpressApplication): void {
  app.setGlobalPrefix(API_PREFIX);

  // Same as the Express default, stated explicitly so the limit is visible and
  // tunable rather than inherited. An unbounded body is a trivial way to make a
  // process allocate until it dies.
  app.useBodyParser('json', { limit: MAX_BODY_SIZE });
  app.useBodyParser('urlencoded', { limit: MAX_BODY_SIZE, extended: true });

  // Lets Nest run module shutdown hooks on SIGTERM, which is what closes the
  // database pool cleanly. Matters from Phase 10, costs nothing now.
  app.enableShutdownHooks();

  // No CORS. CORS only ever relaxes the browser's same-origin policy; it never
  // hardens anything. The Vite dev proxy, and Nginx in production, keep the API
  // same-origin, so there is nothing to relax.
}
