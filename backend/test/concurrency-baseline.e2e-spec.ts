import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource, type EntityManager, type QueryRunner } from 'typeorm';
import { createTestApp } from './create-test-app.js';
import {
  closeTransactions,
  errorMessage,
  openTransactions,
  race,
} from './support/race.js';

const PASSWORD = 'a-long-enough-password';
const ATTEMPTS = 20;

function isoIn(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * The control group for Phase 4. These tests run the two WRONG forms directly
 * against Postgres and assert how each one fails. Nothing here is production
 * code and none of it gets fixed: it is the "before" the conditional UPDATE is
 * measured against, and it must keep failing in exactly these ways.
 */
describe('Concurrency baseline (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;

  let adminToken: string;
  let buyerIds: string[] = [];
  let tier: string;

  async function registerAndLogin(
    email: string,
    role: 'USER' | 'ADMIN' = 'USER',
  ): Promise<{ id: string; token: string }> {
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

  async function availableOf(id: string): Promise<number | undefined> {
    const rows: { quantity_available: number }[] = await dataSource.query(
      'SELECT quantity_available FROM ticket_types WHERE id = $1',
      [id],
    );

    return rows[0]?.quantity_available;
  }

  async function countReservations(): Promise<string> {
    const rows: { count: string }[] = await dataSource.query(
      'SELECT count(*)::text AS count FROM reservations',
    );

    return rows[0].count;
  }

  async function readAvailable(
    runner: QueryRunner,
    id: string,
  ): Promise<number> {
    const rows: { quantity_available: number }[] = await runner.query(
      'SELECT quantity_available FROM ticket_types WHERE id = $1',
      [id],
    );

    return rows[0].quantity_available;
  }

  async function holdTicket(
    runner: QueryRunner,
    userId: string,
    absoluteValue: number,
  ): Promise<void> {
    await runner.query(
      'UPDATE ticket_types SET quantity_available = $2 WHERE id = $1',
      [tier, absoluteValue],
    );

    await runner.query(
      `INSERT INTO reservations (user_id, ticket_type_id, quantity, expires_at)
       VALUES ($1, $2, 1, now() + interval '15 minutes')`,
      [userId, tier],
    );
  }

  // FORM 2 — exactly what Phase 3 shipped: relative decrement, no guard.
  async function naiveReserve(
    manager: EntityManager,
    userId: string,
  ): Promise<void> {
    await manager.query(
      'UPDATE ticket_types SET quantity_available = quantity_available - 1 WHERE id = $1',
      [tier],
    );

    await manager.query(
      `INSERT INTO reservations (user_id, ticket_type_id, quantity, expires_at)
       VALUES ($1, $2, 1, now() + interval '15 minutes')`,
      [userId, tier],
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
      'TRUNCATE TABLE outbox, payments, reservations, ticket_types, events, users, organizations CASCADE',
    );

    const admin = await registerAndLogin('admin@example.com', 'ADMIN');
    adminToken = admin.token;

    buyerIds = [];
    for (let i = 0; i < ATTEMPTS; i += 1) {
      const buyer = await registerAndLogin(`buyer${String(i)}@example.com`);
      buyerIds.push(buyer.id);
    }

    const organization = await request(app.getHttpServer())
      .post('/api/v1/organizations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Alpha' })
      .expect(201);

    const event = await request(app.getHttpServer())
      .post(`/api/v1/organizations/${organization.body.id}/events`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Last Ticket', startsAt: isoIn(10), endsAt: isoIn(11) })
      .expect(201);

    // One ticket. One.
    const created = await request(app.getHttpServer())
      .post(`/api/v1/events/${event.body.id}/ticket-types`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'General', priceCredits: 10, quantityTotal: 1 })
      .expect(201);

    tier = created.body.id;

    await request(app.getHttpServer())
      .post(`/api/v1/events/${event.body.id}/publish`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(201);
  });

  describe('Form 1 — read, compute, write an absolute value', () => {
    let runners: QueryRunner[] = [];

    afterEach(async () => {
      await closeTransactions(runners);
      runners = [];
    });

    it('oversells silently: two buyers, one ticket, two reservations', async () => {
      runners = await openTransactions(dataSource, 2);
      const [a, b] = runners;

      // Both read before either writes. Deterministic, not a lucky interleave.
      const seenByA = await readAvailable(a, tier);
      const seenByB = await readAvailable(b, tier);

      expect(seenByA).toBe(1);
      expect(seenByB).toBe(1); // B never learns that A is about to take it

      await holdTicket(a, buyerIds[0], seenByA - 1);
      await a.commitTransaction();

      await holdTicket(b, buyerIds[1], seenByB - 1);
      await b.commitTransaction();

      // 0 >= 0, so ticket_types_available_within_total is perfectly happy.
      await expect(availableOf(tier)).resolves.toBe(0);

      // And two people own the same seat.
      await expect(countReservations()).resolves.toBe('2');
    });

    it('never raises an error, which is what makes it dangerous', async () => {
      runners = await openTransactions(dataSource, 2);
      const [a, b] = runners;

      const seenByA = await readAvailable(a, tier);
      const seenByB = await readAvailable(b, tier);

      await expect(
        holdTicket(a, buyerIds[0], seenByA - 1),
      ).resolves.toBeUndefined();
      await a.commitTransaction();

      await expect(
        holdTicket(b, buyerIds[1], seenByB - 1),
      ).resolves.toBeUndefined();
      await b.commitTransaction();
    });
  });

  describe('Form 2 — relative decrement, no guard (what Phase 3 shipped)', () => {
    it('does not oversell, but the losers get a constraint violation', async () => {
      const outcome = await race(dataSource, ATTEMPTS, (manager, index) =>
        naiveReserve(manager, buyerIds[index]),
      );

      expect(outcome.fulfilled).toHaveLength(1);
      expect(outcome.rejected).toHaveLength(ATTEMPTS - 1);

      // Every loser is a constraint violation, not a business decision. That
      // is the whole complaint: the CHECK is doing the query's job.
      for (const error of outcome.rejected) {
        expect(errorMessage(error)).toContain(
          'ticket_types_available_within_total',
        );
      }
    });

    it('keeps the data truthful even while failing', async () => {
      await race(dataSource, ATTEMPTS, (manager, index) =>
        naiveReserve(manager, buyerIds[index]),
      );

      await expect(availableOf(tier)).resolves.toBe(0);
      await expect(countReservations()).resolves.toBe('1');
    });
  });
});
