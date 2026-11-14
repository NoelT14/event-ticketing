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
describe('Ticket types (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;

  let adminToken: string;
  let organizerToken: string;
  let customerToken: string;
  let eventA: string;
  let eventB: string;

  const validTier = { name: 'General', priceCredits: 25, quantityTotal: 500 };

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

  async function createTier(
    eventId: string,
    token: string,
    body: Record<string, unknown> = validTier,
  ): Promise<string> {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/events/${eventId}/ticket-types`)
      .set('Authorization', `Bearer ${token}`)
      .send(body)
      .expect(201);

    return response.body.id;
  }

  async function tierRow(
    id: string,
  ): Promise<
    | { name: string; quantity_total: number; quantity_available: number }
    | undefined
  > {
    const rows: {
      name: string;
      quantity_total: number;
      quantity_available: number;
    }[] = await dataSource.query(
      'SELECT name, quantity_total, quantity_available FROM ticket_types WHERE id = $1',
      [id],
    );

    return rows[0];
  }

  // Nothing sells tickets until slice 5, so "already sold" is simulated.
  async function markSold(id: string, sold: number): Promise<void> {
    await dataSource.query(
      'UPDATE ticket_types SET quantity_available = quantity_total - $2 WHERE id = $1',
      [id, sold],
    );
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

    organizerToken = await registerAndLogin('organizer@example.com');

    await request(app.getHttpServer())
      .post(`/api/v1/organizations/${organizations.Alpha}/organizers`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ userId: await idOf(organizerToken) })
      .expect(204);

    customerToken = await registerAndLogin('customer@example.com');

    for (const [orgName, target] of [
      ['Alpha', 'A'],
      ['Beta', 'B'],
    ]) {
      const created = await request(app.getHttpServer())
        .post(`/api/v1/organizations/${organizations[orgName]}/events`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: `Concert ${target}`,
          startsAt: isoIn(30),
          endsAt: isoIn(31),
        })
        .expect(201);

      if (target === 'A') {
        eventA = created.body.id;
      } else {
        eventB = created.body.id;
      }
    }
  });

  describe('POST /events/:eventId/ticket-types', () => {
    it('rejects an unauthenticated request', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/events/${eventA}/ticket-types`)
        .send(validTier)
        .expect(401);
    });

    it('refuses a plain customer with 403', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/events/${eventA}/ticket-types`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send(validTier)
        .expect(403);
    });

    it('creates a tier with everything still available', async () => {
      const response = await request(app.getHttpServer())
        .post(`/api/v1/events/${eventA}/ticket-types`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send(validTier)
        .expect(201);

      expect(response.body).toMatchObject({
        eventId: eventA,
        name: 'General',
        priceCredits: 25,
        quantityTotal: 500,
        quantityAvailable: 500,
      });
    });

    it('gives the organizer 404 on another venue event, and writes nothing', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/events/${eventB}/ticket-types`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send(validTier)
        .expect(404);

      const rows: { count: string }[] = await dataSource.query(
        'SELECT count(*)::text AS count FROM ticket_types',
      );

      expect(rows[0].count).toBe('0');
    });

    it('returns 404 for an unknown event', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/events/${UNKNOWN_ID}/ticket-types`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validTier)
        .expect(404);
    });

    it('rejects a duplicate name within the same event', async () => {
      await createTier(eventA, organizerToken);

      await request(app.getHttpServer())
        .post(`/api/v1/events/${eventA}/ticket-types`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send(validTier)
        .expect(409);
    });

    // Uniqueness is scoped to the event, not global.
    it('allows the same name on a different event', async () => {
      await createTier(eventA, organizerToken);

      await request(app.getHttpServer())
        .post(`/api/v1/events/${eventB}/ticket-types`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validTier)
        .expect(201);
    });

    it.each([
      ['a negative price', { priceCredits: -1 }],
      ['a zero quantity', { quantityTotal: 0 }],
      ['a client-set available count', { quantityAvailable: 5 }],
      ['a client-set eventId', { eventId: UNKNOWN_ID }],
    ])('rejects %s with 400', async (_label, patch) => {
      await request(app.getHttpServer())
        .post(`/api/v1/events/${eventA}/ticket-types`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send({ ...validTier, ...patch })
        .expect(400);
    });
  });

  describe('PATCH /ticket-types/:id', () => {
    it('renames and reprices a tier', async () => {
      const id = await createTier(eventA, organizerToken);

      const response = await request(app.getHttpServer())
        .patch(`/api/v1/ticket-types/${id}`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send({ name: 'Standard', priceCredits: 30 })
        .expect(200);

      expect(response.body).toMatchObject({
        name: 'Standard',
        priceCredits: 30,
      });
    });

    // 80 sold, raise 500 -> 600, so available must go 420 -> 520.
    it('refuses a rename to a name the event already uses, with 409', async () => {
      await createTier(eventA, organizerToken);
      const id = await createTier(eventA, organizerToken, {
        ...validTier,
        name: 'Balcony',
      });

      await request(app.getHttpServer())
        .patch(`/api/v1/ticket-types/${id}`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send({ name: validTier.name })
        .expect(409);

      expect((await tierRow(id))?.name).toBe('Balcony');
    });

    it('raising capacity raises what is available by the same amount', async () => {
      const id = await createTier(eventA, organizerToken);
      await markSold(id, 80);

      const response = await request(app.getHttpServer())
        .patch(`/api/v1/ticket-types/${id}`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send({ quantityTotal: 600 })
        .expect(200);

      expect(response.body).toMatchObject({
        quantityTotal: 600,
        quantityAvailable: 520,
      });
    });

    it('lowering capacity keeps what is already sold', async () => {
      const id = await createTier(eventA, organizerToken);
      await markSold(id, 80);

      const response = await request(app.getHttpServer())
        .patch(`/api/v1/ticket-types/${id}`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send({ quantityTotal: 100 })
        .expect(200);

      expect(response.body).toMatchObject({
        quantityTotal: 100,
        quantityAvailable: 20,
      });
    });

    // You cannot un-sell tickets people already hold.
    it('refuses to cut capacity below what is already sold', async () => {
      const id = await createTier(eventA, organizerToken);
      await markSold(id, 480);

      await request(app.getHttpServer())
        .patch(`/api/v1/ticket-types/${id}`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send({ quantityTotal: 100 })
        .expect(400);

      await expect(tierRow(id)).resolves.toMatchObject({
        quantity_total: 500,
        quantity_available: 20,
      });
    });

    it('gives 404 on another venue tier, and leaves the row alone', async () => {
      const id = await createTier(eventB, adminToken);

      await request(app.getHttpServer())
        .patch(`/api/v1/ticket-types/${id}`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send({ name: 'Hijacked' })
        .expect(404);

      await expect(tierRow(id)).resolves.toMatchObject({ name: 'General' });
    });

    it('refuses a plain customer with 403', async () => {
      const id = await createTier(eventA, organizerToken);

      await request(app.getHttpServer())
        .patch(`/api/v1/ticket-types/${id}`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ name: 'Hijacked' })
        .expect(403);
    });
  });

  describe('the publish rule', () => {
    it('refuses to publish an event with no tiers', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/events/${eventA}/publish`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .expect(409);
    });

    it('publishes once a tier exists', async () => {
      await createTier(eventA, organizerToken);

      const response = await request(app.getHttpServer())
        .post(`/api/v1/events/${eventA}/publish`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .expect(201);

      expect(response.body.status).toBe('PUBLISHED');
    });

    // Catches countBy(where) written as count(): B has no tiers of its own.
    it('counts only the tiers of the event being published', async () => {
      await createTier(eventA, organizerToken);

      await request(app.getHttpServer())
        .post(`/api/v1/events/${eventB}/publish`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(409);
    });
  });

  // These bypass the API entirely: the constraints, not the validation.
  describe('database constraints', () => {
    it('refuses a negative available count', async () => {
      const id = await createTier(eventA, organizerToken);

      await expect(
        dataSource.query(
          'UPDATE ticket_types SET quantity_available = -1 WHERE id = $1',
          [id],
        ),
      ).rejects.toThrow();
    });

    it('refuses more available than ever existed', async () => {
      const id = await createTier(eventA, organizerToken);

      await expect(
        dataSource.query(
          'UPDATE ticket_types SET quantity_available = quantity_total + 1 WHERE id = $1',
          [id],
        ),
      ).rejects.toThrow();
    });

    it('refuses to delete an event that still has tiers', async () => {
      await createTier(eventA, organizerToken);

      await expect(
        dataSource.query('DELETE FROM events WHERE id = $1', [eventA]),
      ).rejects.toThrow();
    });
  });
});
