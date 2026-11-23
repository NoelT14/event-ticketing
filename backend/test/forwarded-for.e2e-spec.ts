import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createTestApp } from './create-test-app.js';

// The throttler's own count of what is left in the caller's bucket for this route.
async function remaining(
  app: NestExpressApplication,
  path: string,
  forwardedFor: string,
): Promise<number> {
  const response = await request(app.getHttpServer()).get(path).set('X-Forwarded-For', forwardedFor);
  return Number(response.headers['x-ratelimit-remaining']);
}

// A bucket's window starts at its first hit, so each case uses a bucket nothing else touches.
describe('X-Forwarded-For and the rate limiter (e2e)', () => {
  describe('with no trusted proxy, as in development', () => {
    let app: NestExpressApplication;

    beforeAll(async () => {
      app = await createTestApp({ rateLimit: true });
    });

    afterAll(async () => {
      await app.close();
    });

    it('ignores the header: two forwarded addresses share the socket bucket', async () => {
      const path = `/api/v1/events/${randomUUID()}`;
      const first = await remaining(app, path, '203.0.113.1');

      expect(await remaining(app, path, '203.0.113.2')).toBe(first - 1);
    });
  });

  describe('behind a trusted proxy', () => {
    let app: NestExpressApplication;

    beforeAll(async () => {
      app = await createTestApp({ rateLimit: true, trustProxy: 'loopback' });
    });

    afterAll(async () => {
      await app.close();
    });

    it('gives each forwarded client a bucket of its own', async () => {
      const a = await remaining(app, '/api/v1/events', '203.0.113.11');

      expect(await remaining(app, '/api/v1/events', '203.0.113.12')).toBe(a);
    });

    it('never keys on an address the client wrote itself', async () => {
      const real = await remaining(app, '/api/v1/events', '203.0.113.21');

      expect(await remaining(app, '/api/v1/events', '198.51.100.7, 203.0.113.21')).toBe(real - 1);
    });
  });
});
