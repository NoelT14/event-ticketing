import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createTestApp } from './create-test-app.js';

const PASSWORD = 'a-long-enough-password';
const UNKNOWN_ID = '11111111-1111-4111-8111-111111111111';

const PRICE = 25;
const QUANTITY = 2;
const COST = PRICE * QUANTITY;

function isoIn(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

interface Account {
  id: string;
  token: string;
}

// Truncates outbox, payments, reservations, ticket_types, events, users, organizations.
describe('Confirmation and payments (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;

  let admin: Account;
  let buyer: Account;
  let otherBuyer: Account;

  let tier: string;
  let reservation: string;
  let startingCredits: number;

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

  function confirm(id: string, token: string): request.Test {
    return request(app.getHttpServer())
      .post(`/api/v1/reservations/${id}/confirm`)
      .set('Authorization', `Bearer ${token}`);
  }

  async function balanceOf(id: string): Promise<number | undefined> {
    const rows: { credits: number }[] = await dataSource.query(
      'SELECT credits FROM users WHERE id = $1',
      [id],
    );

    return rows[0]?.credits;
  }

  async function availableOf(id: string): Promise<number | undefined> {
    const rows: { quantity_available: number }[] = await dataSource.query(
      'SELECT quantity_available FROM ticket_types WHERE id = $1',
      [id],
    );

    return rows[0]?.quantity_available;
  }

  async function statusOf(id: string): Promise<string | undefined> {
    const rows: { status: string }[] = await dataSource.query(
      'SELECT status FROM reservations WHERE id = $1',
      [id],
    );

    return rows[0]?.status;
  }

  async function countPayments(): Promise<string> {
    const rows: { count: string }[] = await dataSource.query(
      'SELECT count(*)::text AS count FROM payments',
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

    startingCredits = (await balanceOf(buyer.id)) ?? 0;

    const organization = await request(app.getHttpServer())
      .post('/api/v1/organizations')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Alpha' })
      .expect(201);

    const event = await request(app.getHttpServer())
      .post(`/api/v1/organizations/${organization.body.id}/events`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Alpha Live', startsAt: isoIn(10), endsAt: isoIn(11) })
      .expect(201);

    const created = await request(app.getHttpServer())
      .post(`/api/v1/events/${event.body.id}/ticket-types`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'General', priceCredits: PRICE, quantityTotal: 100 })
      .expect(201);

    tier = created.body.id;

    await request(app.getHttpServer())
      .post(`/api/v1/events/${event.body.id}/publish`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(201);

    const held = await request(app.getHttpServer())
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ ticketTypeId: tier, quantity: QUANTITY })
      .expect(201);

    reservation = held.body.id;
  });

  describe('confirming', () => {
    it('marks the reservation confirmed and writes a payment', async () => {
      const response = await confirm(reservation, buyer.token).expect(201);

      expect(response.body.reservation.status).toBe('CONFIRMED');
      expect(response.body.payment).toMatchObject({
        reservationId: reservation,
        userId: buyer.id,
        amountCredits: COST,
      });
    });

    it('takes exactly price times quantity from the balance', async () => {
      await confirm(reservation, buyer.token).expect(201);

      await expect(balanceOf(buyer.id)).resolves.toBe(startingCredits - COST);
    });

    // The tickets left at creation; paying must not take them a second time.
    it('does not touch the inventory again', async () => {
      const before = await availableOf(tier);

      await confirm(reservation, buyer.token).expect(201);

      await expect(availableOf(tier)).resolves.toBe(before);
    });

    it('records exactly one payment row', async () => {
      await confirm(reservation, buyer.token).expect(201);

      await expect(countPayments()).resolves.toBe('1');
    });
  });

  describe('refusing', () => {
    it('refuses an insufficient balance with 409, and moves nothing', async () => {
      await dataSource.query('UPDATE users SET credits = $2 WHERE id = $1', [
        buyer.id,
        COST - 1,
      ]);

      await confirm(reservation, buyer.token).expect(409);

      await expect(balanceOf(buyer.id)).resolves.toBe(COST - 1);
      await expect(statusOf(reservation)).resolves.toBe('PENDING');
      await expect(countPayments()).resolves.toBe('0');
    });

    it('refuses to confirm twice with 409, and charges once', async () => {
      await confirm(reservation, buyer.token).expect(201);
      await confirm(reservation, buyer.token).expect(409);

      await expect(balanceOf(buyer.id)).resolves.toBe(startingCredits - COST);
      await expect(countPayments()).resolves.toBe('1');
    });

    it('refuses a cancelled reservation with 409', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/reservations/${reservation}/cancel`)
        .set('Authorization', `Bearer ${buyer.token}`)
        .expect(201);

      await confirm(reservation, buyer.token).expect(409);
    });

    it('refuses an expired reservation with 409', async () => {
      await dataSource.query(
        "UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = $1",
        [reservation],
      );

      await confirm(reservation, buyer.token).expect(409);

      await expect(balanceOf(buyer.id)).resolves.toBe(startingCredits);
      await expect(countPayments()).resolves.toBe('0');
    });

    it('gives 404 on another buyer reservation', async () => {
      await confirm(reservation, otherBuyer.token).expect(404);

      await expect(statusOf(reservation)).resolves.toBe('PENDING');
    });

    it('returns 404 for an unknown reservation', async () => {
      await confirm(UNKNOWN_ID, buyer.token).expect(404);
    });

    it('rejects an unauthenticated request', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/reservations/${reservation}/confirm`)
        .expect(401);
    });
  });

  // These bypass the API entirely: the constraints, not the code.
  describe('database constraints', () => {
    it('refuses a second payment for the same reservation', async () => {
      await confirm(reservation, buyer.token).expect(201);

      await expect(
        dataSource.query(
          'INSERT INTO payments (reservation_id, user_id, amount_credits) VALUES ($1, $2, $3)',
          [reservation, buyer.id, COST],
        ),
      ).rejects.toThrow();
    });

    it('refuses to overdraw a balance', async () => {
      await expect(
        dataSource.query(
          'UPDATE users SET credits = credits - $2 WHERE id = $1',
          [buyer.id, startingCredits + 1],
        ),
      ).rejects.toThrow();
    });

    it('refuses to delete a reservation that has a payment', async () => {
      await confirm(reservation, buyer.token).expect(201);

      await expect(
        dataSource.query('DELETE FROM reservations WHERE id = $1', [
          reservation,
        ]),
      ).rejects.toThrow();
    });
  });
});
