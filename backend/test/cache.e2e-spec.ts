import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { cacheKeys } from '../src/cache/cache-keys.js';
import { REDIS } from '../src/redis/redis.module.js';
import { createTestApp } from './create-test-app.js';

const PASSWORD = 'a-long-enough-password';
const UNKNOWN_ID = '11111111-1111-4111-8111-111111111111';

function isoIn(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

describe('Cache (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let redis: Redis;

  let adminToken: string;
  let organization: string;
  let eventId: string;
  let tier: string;

  async function registerAndLogin(
    email: string,
    role: 'USER' | 'ADMIN' = 'USER',
  ): Promise<string> {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password: PASSWORD })
      .expect(201);

    if (role !== 'USER') {
      await dataSource.query('UPDATE users SET role = $1 WHERE email = $2', [
        role,
        email,
      ]);
    }

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);

    return login.body.accessToken;
  }

  async function createPublishedEvent(name: string): Promise<string> {
    const event = await request(app.getHttpServer())
      .post(`/api/v1/organizations/${organization}/events`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name, startsAt: isoIn(10), endsAt: isoIn(11) })
      .expect(201);

    const created = await request(app.getHttpServer())
      .post(`/api/v1/events/${event.body.id}/ticket-types`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'General', priceCredits: 25, quantityTotal: 100 })
      .expect(201);

    tier = created.body.id;

    await request(app.getHttpServer())
      .post(`/api/v1/events/${event.body.id}/publish`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(201);

    return event.body.id;
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
    redis = app.get(REDIS);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE TABLE outbox, payments, reservations, ticket_types, events, users, organizations CASCADE',
    );
    await redis.flushdb();

    adminToken = await registerAndLogin('admin@example.com', 'ADMIN');

    const created = await request(app.getHttpServer())
      .post('/api/v1/organizations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Alpha' })
      .expect(201);

    organization = created.body.id;
    eventId = await createPublishedEvent('Alpha Live');
  });

  describe('reading', () => {
    it('serves the same bytes twice', async () => {
      const first = await request(app.getHttpServer())
        .get('/api/v1/events')
        .expect(200);

      const second = await request(app.getHttpServer())
        .get('/api/v1/events')
        .expect(200);

      expect(second.body).toEqual(first.body);
    });

    // Changing the row behind the cache's back proves Postgres was not read.
    it('does not reach the database on a hit', async () => {
      await request(app.getHttpServer()).get('/api/v1/events').expect(200);

      await dataSource.query('UPDATE events SET name = $1 WHERE id = $2', [
        'Renamed Behind The Cache',
        eventId,
      ]);

      const cached = await request(app.getHttpServer())
        .get('/api/v1/events')
        .expect(200);

      expect(cached.body.items[0].name).toBe('Alpha Live');
    });

    it('caches the detail page with its tiers', async () => {
      const first = await request(app.getHttpServer())
        .get(`/api/v1/events/${eventId}`)
        .expect(200);

      await dataSource.query(
        'UPDATE ticket_types SET price_credits = 999 WHERE id = $1',
        [tier],
      );

      const second = await request(app.getHttpServer())
        .get(`/api/v1/events/${eventId}`)
        .expect(200);

      expect(second.body).toEqual(first.body);
      expect(second.body.ticketTypes[0].priceCredits).toBe(25);
    });

    it('gives every key a TTL', async () => {
      await request(app.getHttpServer()).get('/api/v1/events').expect(200);
      await request(app.getHttpServer())
        .get(`/api/v1/events/${eventId}`)
        .expect(200);

      await expect(
        redis.ttl(cacheKeys.eventsFirstPage()),
      ).resolves.toBeGreaterThan(0);
      await expect(
        redis.ttl(cacheKeys.eventDetail(eventId)),
      ).resolves.toBeGreaterThan(0);
    });

    it('does not cache a deep page', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/events?limit=20&offset=20')
        .expect(200);

      const keys = await redis.keys('cache:events:list*');

      expect(keys).toHaveLength(0);
    });

    it('does not cache a non-default page size', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/events?limit=5')
        .expect(200);

      await expect(redis.exists(cacheKeys.eventsFirstPage())).resolves.toBe(0);
    });
  });

  describe('invalidation', () => {
    it('publishing shows the event immediately, without waiting for the TTL', async () => {
      const before = await request(app.getHttpServer())
        .get('/api/v1/events')
        .expect(200);

      expect(before.body.total).toBe(1);

      await createPublishedEvent('Second Concert');

      const after = await request(app.getHttpServer())
        .get('/api/v1/events')
        .expect(200);

      expect(after.body.total).toBe(2);
    });

    it('renaming an event shows up at once', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/events/${eventId}`)
        .expect(200);

      await request(app.getHttpServer())
        .patch(`/api/v1/events/${eventId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Renamed Properly' })
        .expect(200);

      const detail = await request(app.getHttpServer())
        .get(`/api/v1/events/${eventId}`)
        .expect(200);

      expect(detail.body.name).toBe('Renamed Properly');
    });

    it('adding a tier shows up at once', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/events/${eventId}`)
        .expect(200);

      await request(app.getHttpServer())
        .post(`/api/v1/events/${eventId}/ticket-types`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'VIP', priceCredits: 90, quantityTotal: 40 })
        .expect(201);

      const detail = await request(app.getHttpServer())
        .get(`/api/v1/events/${eventId}`)
        .expect(200);

      expect(detail.body.ticketTypes).toHaveLength(2);
    });

    // The PATCH carries the tier id; the stale key is the parent event's.
    it('editing a tier invalidates the parent event, not the tier', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/events/${eventId}`)
        .expect(200);

      await request(app.getHttpServer())
        .patch(`/api/v1/ticket-types/${tier}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ priceCredits: 30 })
        .expect(200);

      const detail = await request(app.getHttpServer())
        .get(`/api/v1/events/${eventId}`)
        .expect(200);

      expect(detail.body.ticketTypes[0].priceCredits).toBe(30);
    });
  });

  describe('penetration', () => {
    it('remembers that an id does not exist', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/events/${UNKNOWN_ID}`)
        .expect(404);

      await expect(
        redis.exists(cacheKeys.eventMissing(UNKNOWN_ID)),
      ).resolves.toBe(1);
    });

    it('serves the second miss from the negative key', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/events/${UNKNOWN_ID}`)
        .expect(404);

      await request(app.getHttpServer())
        .get(`/api/v1/events/${UNKNOWN_ID}`)
        .expect(404);
    });

    it('publishing clears the negative key', async () => {
      const draft = await request(app.getHttpServer())
        .post(`/api/v1/organizations/${organization}/events`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Not Yet', startsAt: isoIn(20), endsAt: isoIn(21) })
        .expect(201);

      await request(app.getHttpServer())
        .get(`/api/v1/events/${draft.body.id}`)
        .expect(404);

      await request(app.getHttpServer())
        .post(`/api/v1/events/${draft.body.id}/ticket-types`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'General', priceCredits: 10, quantityTotal: 10 })
        .expect(201);

      await request(app.getHttpServer())
        .post(`/api/v1/events/${draft.body.id}/publish`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(201);

      await request(app.getHttpServer())
        .get(`/api/v1/events/${draft.body.id}`)
        .expect(200);
    });

    it('writes nothing for a malformed id', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/events/not-a-uuid')
        .expect(400);

      const keys = await redis.keys('cache:events:*');

      expect(keys).toHaveLength(0);
    });
  });

  describe('stampede', () => {
    it('lets one caller recompute and the rest ride along', async () => {
      await redis.flushdb();
      // Supertest would start the server for the first request and close it when that one ends.
      await app.listen(0, '127.0.0.1');
      const url = await app.getUrl();

      const responses = await Promise.all(
        Array.from({ length: 50 }, () =>
          request(url).get('/api/v1/events').expect(200),
        ),
      );

      for (const response of responses) {
        expect(response.body).toEqual(responses[0].body);
      }

      await expect(redis.exists(cacheKeys.eventsFirstPage())).resolves.toBe(1);
    });
  });

  describe('Redis being down', () => {
    it('still serves both public routes', async () => {
      const broken = await createTestApp();
      const brokenRedis = broken.get<Redis>(REDIS);

      brokenRedis.disconnect();

      try {
        await request(broken.getHttpServer()).get('/api/v1/events').expect(200);
        await request(broken.getHttpServer())
          .get(`/api/v1/events/${eventId}`)
          .expect(200);
      } finally {
        await broken.close();
      }
    });
  });
});
