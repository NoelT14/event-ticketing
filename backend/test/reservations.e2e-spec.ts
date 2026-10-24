import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createTestApp } from './create-test-app.js';

const PASSWORD = 'a-long-enough-password';
const UNKNOWN_ID = '11111111-1111-4111-8111-111111111111';

function isoIn(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

interface Account {
  id: string;
  token: string;
}

// Truncates outbox, payments, reservations, ticket_types, events, users, organizations.
describe('Reservations (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;

  let admin: Account;
  let buyer: Account;
  let otherBuyer: Account;

  let organization: string;
  let publishedTier: string;
  let draftTier: string;

  async function registerAndLogin(
    email: string,
    role: 'USER' | 'ADMIN' = 'USER',
  ): Promise<Account> {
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

    const me = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(200);

    return { id: me.body.id, token: login.body.accessToken };
  }

  async function createEvent(
    name: string,
    startsInDays: number,
  ): Promise<string> {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/organizations/${organization}/events`)
      .set('Authorization', `Bearer ${admin.token}`)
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
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name, priceCredits, quantityTotal })
      .expect(201);

    return response.body.id;
  }

  function reserve(token: string, body: Record<string, unknown>): request.Test {
    return request(app.getHttpServer())
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  }

  async function availableOf(tierId: string): Promise<number | undefined> {
    const rows: { quantity_available: number }[] = await dataSource.query(
      'SELECT quantity_available FROM ticket_types WHERE id = $1',
      [tierId],
    );

    return rows[0]?.quantity_available;
  }

  async function reservationRow(
    id: string,
  ): Promise<{ status: string; quantity: number } | undefined> {
    const rows: { status: string; quantity: number }[] = await dataSource.query(
      'SELECT status, quantity FROM reservations WHERE id = $1',
      [id],
    );

    return rows[0];
  }

  async function countReservations(): Promise<string> {
    const rows: { count: string }[] = await dataSource.query(
      'SELECT count(*)::text AS count FROM reservations',
    );

    return rows[0].count;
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
      'TRUNCATE TABLE outbox, payments, reservations, ticket_types, events, users, organizations CASCADE',
    );

    admin = await registerAndLogin('admin@example.com', 'ADMIN');
    buyer = await registerAndLogin('buyer@example.com');
    otherBuyer = await registerAndLogin('other@example.com');

    const created = await request(app.getHttpServer())
      .post('/api/v1/organizations')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Alpha' })
      .expect(201);

    organization = created.body.id;

    const published = await createEvent('Alpha Live', 10);
    publishedTier = await addTier(published, 'General', 25, 100);

    await request(app.getHttpServer())
      .post(`/api/v1/events/${published}/publish`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(201);

    // Stays a DRAFT: nothing on it may be reserved.
    const draft = await createEvent('Alpha Draft', 20);
    draftTier = await addTier(draft, 'General', 25, 100);
  });

  describe('POST /reservations', () => {
    it('rejects an unauthenticated request', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/reservations')
        .send({ ticketTypeId: publishedTier, quantity: 2 })
        .expect(401);
    });

    // Buying is not role-gated: a plain USER is the normal customer.
    it('lets a plain customer reserve', async () => {
      const response = await reserve(buyer.token, {
        ticketTypeId: publishedTier,
        quantity: 2,
      }).expect(201);

      expect(response.body).toMatchObject({
        userId: buyer.id,
        ticketTypeId: publishedTier,
        quantity: 2,
        status: 'PENDING',
      });
    });

    it('holds the inventory at creation, before any payment', async () => {
      await reserve(buyer.token, {
        ticketTypeId: publishedTier,
        quantity: 2,
      }).expect(201);

      await expect(availableOf(publishedTier)).resolves.toBe(98);
    });

    it('sets an expiry in the future', async () => {
      const response = await reserve(buyer.token, {
        ticketTypeId: publishedTier,
        quantity: 1,
      }).expect(201);

      expect(new Date(response.body.expiresAt).getTime()).toBeGreaterThan(
        Date.now(),
      );
    });

    it('refuses a tier on a DRAFT event with 404, and writes nothing', async () => {
      await reserve(buyer.token, {
        ticketTypeId: draftTier,
        quantity: 1,
      }).expect(404);

      await expect(countReservations()).resolves.toBe('0');
      await expect(availableOf(draftTier)).resolves.toBe(100);
    });

    it('returns 404 for an unknown ticket type', async () => {
      await reserve(buyer.token, {
        ticketTypeId: UNKNOWN_ID,
        quantity: 1,
      }).expect(404);
    });

    it.each([
      ['a zero quantity', { quantity: 0 }],
      ['a quantity past the per-reservation cap', { quantity: 11 }],
      ['a fractional quantity', { quantity: 1.5 }],
      ['a malformed ticket type id', { ticketTypeId: 'not-a-uuid' }],
      ['a client-set userId', { userId: UNKNOWN_ID }],
      ['a client-set status', { status: 'CONFIRMED' }],
    ])('rejects %s with 400', async (_label, patch) => {
      await reserve(buyer.token, {
        ticketTypeId: publishedTier,
        quantity: 1,
        ...patch,
      }).expect(400);

      await expect(countReservations()).resolves.toBe('0');
    });
  });

  // Phase 4 moved the availability decision into the UPDATE's WHERE. Running
  // out of tickets is now an answer, not a constraint violation.
  describe('the conditional decrement', () => {
    async function publishedEventId(): Promise<string> {
      const rows: { id: string }[] = await dataSource.query(
        "SELECT id FROM events WHERE status = 'PUBLISHED'",
      );

      return rows[0].id;
    }

    it('sells the last ticket and lands on exactly zero', async () => {
      const scarce = await addTier(await publishedEventId(), 'Last One', 10, 1);

      await reserve(buyer.token, {
        ticketTypeId: scarce,
        quantity: 1,
      }).expect(201);

      await expect(availableOf(scarce)).resolves.toBe(0);
    });

    it('refuses the sold-out buyer with 409, not 500', async () => {
      const scarce = await addTier(await publishedEventId(), 'Last One', 10, 1);

      await reserve(buyer.token, {
        ticketTypeId: scarce,
        quantity: 1,
      }).expect(201);

      await reserve(otherBuyer.token, {
        ticketTypeId: scarce,
        quantity: 1,
      }).expect(409);

      await expect(availableOf(scarce)).resolves.toBe(0);
      await expect(countReservations()).resolves.toBe('1');
    });

    // The CHECK is now a backstop that application traffic never reaches.
    it('never reaches the constraint', async () => {
      const scarce = await addTier(await publishedEventId(), 'Last One', 10, 1);

      await reserve(buyer.token, { ticketTypeId: scarce, quantity: 1 }).expect(
        201,
      );

      const response = await reserve(otherBuyer.token, {
        ticketTypeId: scarce,
        quantity: 1,
      }).expect(409);

      expect(JSON.stringify(response.body)).not.toContain(
        'ticket_types_available_within_total',
      );
    });

    // Partial fills are refused whole: 3 left, a request for 5 takes nothing.
    it('refuses a request larger than what remains, atomically', async () => {
      const tier = await addTier(await publishedEventId(), 'Three Left', 10, 3);

      await reserve(buyer.token, {
        ticketTypeId: tier,
        quantity: 5,
      }).expect(409);

      await expect(availableOf(tier)).resolves.toBe(3);
      await expect(countReservations()).resolves.toBe('0');
    });
  });

  describe('GET /reservations', () => {
    it('rejects an unauthenticated request', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/reservations')
        .expect(401);
    });

    it('returns the caller reservations only', async () => {
      await reserve(buyer.token, {
        ticketTypeId: publishedTier,
        quantity: 1,
      }).expect(201);

      await reserve(otherBuyer.token, {
        ticketTypeId: publishedTier,
        quantity: 3,
      }).expect(201);

      const response = await request(app.getHttpServer())
        .get('/api/v1/reservations')
        .set('Authorization', `Bearer ${buyer.token}`)
        .expect(200);

      expect(response.body.total).toBe(1);
      expect(response.body.items[0].userId).toBe(buyer.id);
    });

    it('applies the shared pagination limits', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/reservations?limit=51')
        .set('Authorization', `Bearer ${buyer.token}`)
        .expect(400);
    });
  });

  describe('POST /reservations/:id/cancel', () => {
    async function pendingReservation(quantity = 2): Promise<string> {
      const response = await reserve(buyer.token, {
        ticketTypeId: publishedTier,
        quantity,
      }).expect(201);

      return response.body.id;
    }

    it('returns the inventory and marks the reservation cancelled', async () => {
      const id = await pendingReservation(2);

      const response = await request(app.getHttpServer())
        .post(`/api/v1/reservations/${id}/cancel`)
        .set('Authorization', `Bearer ${buyer.token}`)
        .expect(201);

      expect(response.body.status).toBe('CANCELLED');
      await expect(availableOf(publishedTier)).resolves.toBe(100);
    });

    it('refuses to cancel twice with 409', async () => {
      const id = await pendingReservation();

      await request(app.getHttpServer())
        .post(`/api/v1/reservations/${id}/cancel`)
        .set('Authorization', `Bearer ${buyer.token}`)
        .expect(201);

      await request(app.getHttpServer())
        .post(`/api/v1/reservations/${id}/cancel`)
        .set('Authorization', `Bearer ${buyer.token}`)
        .expect(409);
    });

    // Direct ownership: someone else's reservation is not findable, not forbidden.
    it('gives 404 on another buyer reservation, and leaves it alone', async () => {
      const id = await pendingReservation();

      await request(app.getHttpServer())
        .post(`/api/v1/reservations/${id}/cancel`)
        .set('Authorization', `Bearer ${otherBuyer.token}`)
        .expect(404);

      await expect(reservationRow(id)).resolves.toMatchObject({
        status: 'PENDING',
      });
      await expect(availableOf(publishedTier)).resolves.toBe(98);
    });
  });

  // These bypass the API entirely: the constraints, not the validation.
  describe('database constraints', () => {
    it('refuses a zero quantity', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO reservations (user_id, ticket_type_id, quantity, expires_at)
           VALUES ($1, $2, 0, now() + interval '1 hour')`,
          [buyer.id, publishedTier],
        ),
      ).rejects.toThrow();
    });

    it('refuses a status outside the four we chose', async () => {
      const id = (
        await reserve(buyer.token, {
          ticketTypeId: publishedTier,
          quantity: 1,
        }).expect(201)
      ).body.id;

      await expect(
        dataSource.query(
          "UPDATE reservations SET status = 'REFUNDED' WHERE id = $1",
          [id],
        ),
      ).rejects.toThrow();
    });

    it('refuses to delete a ticket type that still has reservations', async () => {
      await reserve(buyer.token, {
        ticketTypeId: publishedTier,
        quantity: 1,
      }).expect(201);

      await expect(
        dataSource.query('DELETE FROM ticket_types WHERE id = $1', [
          publishedTier,
        ]),
      ).rejects.toThrow();
    });
  });
});
