import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createTestApp } from './create-test-app.js';

const PASSWORD = 'a-long-enough-password';
const UNKNOWN_ID = '11111111-1111-4111-8111-111111111111';

function isoIn(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

// Truncates users, organizations and events.
describe('Events (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;

  let adminToken: string;
  let organizerToken: string;
  let customerToken: string;
  let organizationA: string;
  let organizationB: string;

  const validBody = {
    name: 'Spring Concert',
    description: 'An evening of loud music',
    startsAt: isoIn(30),
    endsAt: isoIn(31),
  };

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

  async function createEventIn(
    organizationId: string,
    token: string,
  ): Promise<string> {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/organizations/${organizationId}/events`)
      .set('Authorization', `Bearer ${token}`)
      .send(validBody)
      .expect(201);

    return response.body.id;
  }

  // Slice 2 made a tier a precondition of publishing.
  async function addTier(eventId: string, token: string): Promise<void> {
    await request(app.getHttpServer())
      .post(`/api/v1/events/${eventId}/ticket-types`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'General', priceCredits: 25, quantityTotal: 100 })
      .expect(201);
  }

  async function rowOf(
    id: string,
  ): Promise<{ name: string; status: string } | undefined> {
    const rows: { name: string; status: string }[] = await dataSource.query(
      'SELECT name, status FROM events WHERE id = $1',
      [id],
    );

    return rows[0];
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

    for (const name of ['Alpha', 'Beta']) {
      const created = await request(app.getHttpServer())
        .post('/api/v1/organizations')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name })
        .expect(201);

      if (name === 'Alpha') {
        organizationA = created.body.id;
      } else {
        organizationB = created.body.id;
      }
    }

    organizerToken = await registerAndLogin('organizer@example.com');

    await request(app.getHttpServer())
      .post(`/api/v1/organizations/${organizationA}/organizers`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ userId: await idOf(organizerToken) })
      .expect(204);

    customerToken = await registerAndLogin('customer@example.com');
  });

  describe('POST /organizations/:id/events', () => {
    it('rejects an unauthenticated request', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/organizations/${organizationA}/events`)
        .send(validBody)
        .expect(401);
    });

    it('refuses a plain customer with 403', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/organizations/${organizationA}/events`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send(validBody)
        .expect(403);
    });

    it('creates a DRAFT for the organizer own organization', async () => {
      const response = await request(app.getHttpServer())
        .post(`/api/v1/organizations/${organizationA}/events`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send(validBody)
        .expect(201);

      expect(response.body).toMatchObject({
        id: expect.any(String),
        organizationId: organizationA,
        name: 'Spring Concert',
        status: 'DRAFT',
      });
    });

    // Cross-tenant creation, and nothing may be written.
    it('gives the organizer 404 for another organization, and writes nothing', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/organizations/${organizationB}/events`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send(validBody)
        .expect(404);

      const rows: { count: string }[] = await dataSource.query(
        'SELECT count(*)::text AS count FROM events',
      );

      expect(rows[0].count).toBe('0');
    });

    it('lets an ADMIN create in either organization', async () => {
      for (const id of [organizationA, organizationB]) {
        const response = await request(app.getHttpServer())
          .post(`/api/v1/organizations/${id}/events`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ ...validBody, name: `Concert ${id.slice(0, 8)}` })
          .expect(201);

        expect(response.body.organizationId).toBe(id);
      }
    });

    it('returns 404 for an unknown organization', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/organizations/${UNKNOWN_ID}/events`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validBody)
        .expect(404);
    });

    it('rejects endsAt before startsAt with 400', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/organizations/${organizationA}/events`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send({ ...validBody, startsAt: isoIn(31), endsAt: isoIn(30) })
        .expect(400);
    });

    it('rejects an unparseable date with 400', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/organizations/${organizationA}/events`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send({ ...validBody, startsAt: 'not-a-date' })
        .expect(400);
    });

    // The DTO declares neither, so the pipe rejects both.
    it.each(['organizationId', 'status'])(
      'rejects a body carrying %s',
      async (field) => {
        await request(app.getHttpServer())
          .post(`/api/v1/organizations/${organizationA}/events`)
          .set('Authorization', `Bearer ${organizerToken}`)
          .send({ ...validBody, [field]: 'PUBLISHED' })
          .expect(400);
      },
    );

    it('returns 400 for a malformed organization id, not 500', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/organizations/not-a-uuid/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(validBody)
        .expect(400);
    });
  });

  describe('PATCH /events/:id', () => {
    it('lets the organizer edit their own event', async () => {
      const id = await createEventIn(organizationA, organizerToken);

      const response = await request(app.getHttpServer())
        .patch(`/api/v1/events/${id}`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send({ name: 'Autumn Concert' })
        .expect(200);

      expect(response.body.name).toBe('Autumn Concert');
      await expect(rowOf(id)).resolves.toMatchObject({
        name: 'Autumn Concert',
      });
    });

    it('gives 404 for another organization event, and leaves the row alone', async () => {
      const id = await createEventIn(organizationB, adminToken);

      await request(app.getHttpServer())
        .patch(`/api/v1/events/${id}`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send({ name: 'Hijacked' })
        .expect(404);

      await expect(rowOf(id)).resolves.toMatchObject({
        name: 'Spring Concert',
      });
    });

    // The invariant needs the stored startsAt as well as the sent endsAt.
    it('rejects moving endsAt before the stored startsAt', async () => {
      const id = await createEventIn(organizationA, organizerToken);

      await request(app.getHttpServer())
        .patch(`/api/v1/events/${id}`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .send({ endsAt: isoIn(1) })
        .expect(400);
    });

    it('refuses a plain customer with 403', async () => {
      const id = await createEventIn(organizationA, organizerToken);

      await request(app.getHttpServer())
        .patch(`/api/v1/events/${id}`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ name: 'Hijacked' })
        .expect(403);
    });
  });

  describe('POST /events/:id/publish', () => {
    it('moves a DRAFT to PUBLISHED', async () => {
      const id = await createEventIn(organizationA, organizerToken);
      await addTier(id, organizerToken);

      const response = await request(app.getHttpServer())
        .post(`/api/v1/events/${id}/publish`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .expect(201);

      expect(response.body.status).toBe('PUBLISHED');
      await expect(rowOf(id)).resolves.toMatchObject({ status: 'PUBLISHED' });
    });

    it('refuses to publish twice with 409', async () => {
      const id = await createEventIn(organizationA, organizerToken);
      await addTier(id, organizerToken);

      await request(app.getHttpServer())
        .post(`/api/v1/events/${id}/publish`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .expect(201);

      await request(app.getHttpServer())
        .post(`/api/v1/events/${id}/publish`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .expect(409);
    });

    it('gives 404 for another organization event, and it stays a DRAFT', async () => {
      const id = await createEventIn(organizationB, adminToken);

      await request(app.getHttpServer())
        .post(`/api/v1/events/${id}/publish`)
        .set('Authorization', `Bearer ${organizerToken}`)
        .expect(404);

      await expect(rowOf(id)).resolves.toMatchObject({ status: 'DRAFT' });
    });
  });

  // These bypass the API entirely: the constraints, not the validation.
  describe('database constraints', () => {
    it('refuses an event that ends before it starts', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO events (organization_id, name, starts_at, ends_at)
           VALUES ($1, 'Impossible', now() + interval '2 days', now() + interval '1 day')`,
          [organizationA],
        ),
      ).rejects.toThrow();
    });

    it('refuses a status it does not recognise', async () => {
      const id = await createEventIn(organizationA, organizerToken);

      await expect(
        dataSource.query(
          `UPDATE events SET status = 'CANCELLED' WHERE id = $1`,
          [id],
        ),
      ).rejects.toThrow();
    });

    it('refuses to delete an organization that still has events', async () => {
      await createEventIn(organizationA, organizerToken);

      await expect(
        dataSource.query('DELETE FROM organizations WHERE id = $1', [
          organizationA,
        ]),
      ).rejects.toThrow();
    });
  });
});
