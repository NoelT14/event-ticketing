import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createTestApp } from './create-test-app.js';

const PASSWORD = 'a-long-enough-password';
const UNKNOWN_ID = '11111111-1111-4111-8111-111111111111';

function isoIn(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

// Truncates users, organizations, events and ticket_types.
describe('Public browsing (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;

  let adminToken: string;
  let organizerToken: string;
  let customerToken: string;

  let alpha: string;
  let beta: string;

  // Alpha holds one published event and one draft; Beta holds one published.
  let alphaPublished: string;
  let alphaDraft: string;
  let betaPublished: string;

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

    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);

    return response.body.accessToken;
  }

  async function idOf(token: string): Promise<string> {
    const response = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    return response.body.id;
  }

  async function createEvent(
    organizationId: string,
    name: string,
    startsInDays: number,
  ): Promise<string> {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/organizations/${organizationId}/events`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name,
        startsAt: isoIn(startsInDays),
        endsAt: isoIn(startsInDays + 1),
      })
      .expect(201);

    return response.body.id;
  }

  async function addTier(
    eventId: string,
    name: string,
    priceCredits: number,
    quantityTotal: number,
  ): Promise<string> {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/events/${eventId}/ticket-types`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name, priceCredits, quantityTotal })
      .expect(201);

    return response.body.id;
  }

  async function publish(eventId: string): Promise<void> {
    await request(app.getHttpServer())
      .post(`/api/v1/events/${eventId}/publish`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(201);
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE TABLE ticket_types, events, users, organizations CASCADE',
    );

    adminToken = await registerAndLogin('admin@example.com', 'ADMIN');

    const organizations: Record<string, string> = {};

    for (const name of ['Alpha', 'Beta']) {
      const created = await request(app.getHttpServer())
        .post('/api/v1/organizations')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name })
        .expect(201);

      organizations[name] = created.body.id;
    }

    alpha = organizations.Alpha;
    beta = organizations.Beta;

    organizerToken = await registerAndLogin('organizer@example.com');

    await request(app.getHttpServer())
      .post(`/api/v1/organizations/${alpha}/organizers`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ userId: await idOf(organizerToken) })
      .expect(204);

    customerToken = await registerAndLogin('customer@example.com');

    // The draft starts soonest on purpose: a missing status filter would put it
    // first in the public listing rather than merely including it.
    alphaDraft = await createEvent(alpha, 'Alpha Draft', 5);

    alphaPublished = await createEvent(alpha, 'Alpha Live', 10);
    await addTier(alphaPublished, 'VIP', 90, 40);
    await addTier(alphaPublished, 'General', 25, 500);
    await publish(alphaPublished);

    betaPublished = await createEvent(beta, 'Beta Night', 20);
    await addTier(betaPublished, 'Standard', 10, 100);
    await publish(betaPublished);
  });

  describe('GET /events', () => {
    it('serves a caller with no Authorization header at all', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/events')
        .expect(200);

      expect(response.body).toMatchObject({ total: 2, limit: 20, offset: 0 });
    });

    it('returns published events only, soonest first', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/events')
        .expect(200);

      expect(
        response.body.items.map((event: { name: string }) => event.name),
      ).toEqual(['Alpha Live', 'Beta Night']);
    });

    it('leaves the draft out of the list entirely', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/events')
        .expect(200);

      const ids = response.body.items.map((event: { id: string }) => event.id);

      expect(ids).not.toContain(alphaDraft);
    });

    // total must count published rows, not every row in the table.
    it('counts only what it would return', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/events')
        .expect(200);

      expect(response.body.total).toBe(2);
    });

    it('pages without overlap and reports the window back', async () => {
      const first = await request(app.getHttpServer())
        .get('/api/v1/events?limit=1&offset=0')
        .expect(200);

      const second = await request(app.getHttpServer())
        .get('/api/v1/events?limit=1&offset=1')
        .expect(200);

      expect(first.body).toMatchObject({ total: 2, limit: 1, offset: 0 });
      expect(second.body).toMatchObject({ total: 2, limit: 1, offset: 1 });

      expect(first.body.items).toHaveLength(1);
      expect(second.body.items).toHaveLength(1);
      expect(first.body.items[0].id).not.toBe(second.body.items[0].id);
    });

    it('carries no ticket types, so a list can never become N+1', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/v1/events')
        .expect(200);

      expect(response.body.items[0].ticketTypes).toBeUndefined();
    });

    it.each([
      ['above the maximum page size', 'limit=51'],
      ['a zero page size', 'limit=0'],
      ['a negative offset', 'offset=-1'],
      ['a non-numeric limit', 'limit=abc'],
      ['an unknown parameter', 'page=2'],
    ])('rejects %s with 400', async (_label, queryString) => {
      await request(app.getHttpServer())
        .get(`/api/v1/events?${queryString}`)
        .expect(400);
    });
  });

  describe('GET /events/:id', () => {
    it('gives an anonymous caller the event with its tiers, cheapest first', async () => {
      const response = await request(app.getHttpServer())
        .get(`/api/v1/events/${alphaPublished}`)
        .expect(200);

      expect(response.body).toMatchObject({
        id: alphaPublished,
        name: 'Alpha Live',
        status: 'PUBLISHED',
      });

      expect(response.body.ticketTypes).toMatchObject([
        { name: 'General', priceCredits: 25, quantityAvailable: 500 },
        { name: 'VIP', priceCredits: 90, quantityAvailable: 40 },
      ]);
    });

    it('hides a draft from the public with 404, not 403', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/events/${alphaDraft}`)
        .expect(404);
    });

    // Public means public for everyone: the owner uses the organization route.
    it('hides a draft from its own organizer on this route too', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/events/${alphaDraft}`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .expect(404);
    });

    it('returns 404 for an unknown id', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/events/${UNKNOWN_ID}`)
        .expect(404);
    });

    // Without ParseUUIDPipe this reaches Postgres and comes back as a 500.
    it('returns 400 for a malformed id', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/events/not-a-uuid')
        .expect(400);
    });
  });

  describe('GET /organizations/:organizationId/events', () => {
    it('rejects an unauthenticated request', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/organizations/${alpha}/events`)
        .expect(401);
    });

    it('refuses a plain customer with 403', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/organizations/${alpha}/events`)
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(403);
    });

    it('shows the owning organizer their drafts as well as published', async () => {
      const response = await request(app.getHttpServer())
        .get(`/api/v1/organizations/${alpha}/events`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .expect(200);

      expect(response.body.total).toBe(2);
      expect(
        response.body.items.map((event: { name: string; status: string }) => [
          event.name,
          event.status,
        ]),
      ).toEqual([
        ['Alpha Draft', 'DRAFT'],
        ['Alpha Live', 'PUBLISHED'],
      ]);
    });

    it('gives the organizer 404 for another venue', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/organizations/${beta}/events`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .expect(404);
    });

    it('lets an admin list any venue', async () => {
      const response = await request(app.getHttpServer())
        .get(`/api/v1/organizations/${beta}/events`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(response.body.total).toBe(1);
      expect(response.body.items[0].id).toBe(betaPublished);
    });

    it('applies the same pagination limits as the public route', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/organizations/${alpha}/events?limit=51`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .expect(400);
    });
  });

  // The guards moved from the class onto the methods, so the protected routes
  // on the same controller need re-proving.
  describe('the write routes are still guarded', () => {
    it('still requires a token to patch an event', async () => {
      await request(app.getHttpServer())
        .patch(`/api/v1/events/${alphaDraft}`)
        .send({ name: 'Hijacked' })
        .expect(401);
    });

    it('still refuses a plain customer patching an event', async () => {
      await request(app.getHttpServer())
        .patch(`/api/v1/events/${alphaDraft}`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ name: 'Hijacked' })
        .expect(403);
    });

    it('still refuses a plain customer publishing an event', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/events/${alphaDraft}/publish`)
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(403);
    });
  });
});
