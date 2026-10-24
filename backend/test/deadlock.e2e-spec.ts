import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource, type QueryRunner } from 'typeorm';
import { createTestApp } from './create-test-app.js';
import {
  closeTransactions,
  errorCode,
  openTransactions,
} from './support/race.js';

const PASSWORD = 'a-long-enough-password';

function isoIn(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * Deadlocks are not a hypothetical. These provoke a real one, then show the
 * rule that prevents it: every path takes the rows in the same order,
 * ticket_types before users.
 */
describe('Deadlocks (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;

  let buyerId: string;
  let tier: string;
  let runners: QueryRunner[] = [];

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

  // Touch a row without changing it: the point is the lock, not the data.
  function lockTier(runner: QueryRunner): Promise<unknown> {
    return runner.query(
      'UPDATE ticket_types SET quantity_available = quantity_available WHERE id = $1',
      [tier],
    );
  }

  function lockUser(runner: QueryRunner): Promise<unknown> {
    return runner.query('UPDATE users SET credits = credits WHERE id = $1', [
      buyerId,
    ]);
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(async () => {
    await closeTransactions(runners);
    runners = [];
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE TABLE outbox, payments, reservations, ticket_types, events, users, organizations CASCADE',
    );

    const admin = await registerAndLogin('admin@example.com', 'ADMIN');
    const buyer = await registerAndLogin('buyer@example.com');
    buyerId = buyer.id;

    const organization = await request(app.getHttpServer())
      .post('/api/v1/organizations')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Alpha' })
      .expect(201);

    const event = await request(app.getHttpServer())
      .post(`/api/v1/organizations/${organization.body.id}/events`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'The Drop', startsAt: isoIn(10), endsAt: isoIn(11) })
      .expect(201);

    const created = await request(app.getHttpServer())
      .post(`/api/v1/events/${event.body.id}/ticket-types`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'General', priceCredits: 10, quantityTotal: 100 })
      .expect(201);

    tier = created.body.id;
  });

  it('deadlocks when two transactions take the same rows in opposite order', async () => {
    runners = await openTransactions(dataSource, 2);
    const [a, b] = runners;

    await lockTier(a);
    await lockUser(b);

    // Each now wants the row the other holds.
    const settled = await Promise.allSettled([lockUser(a), lockTier(b)]);
    const failures = settled.filter((r) => r.status === 'rejected');

    // Postgres breaks the cycle itself rather than hanging forever.
    expect(failures).toHaveLength(1);
    expect(errorCode((failures[0] as PromiseRejectedResult).reason)).toBe(
      '40P01',
    );
  }, 20000);

  it('does not deadlock when both take them in the project order', async () => {
    runners = await openTransactions(dataSource, 2);
    const [a, b] = runners;

    // ticket_types first, users second — the rule written in PHASE_4.md.
    await lockTier(a);

    const second = lockTier(b); // waits for A, does not deadlock

    await lockUser(a);
    await a.commitTransaction();

    await second;
    await lockUser(b);
    await b.commitTransaction();

    // Both finished; nothing was killed.
    expect(a.isTransactionActive).toBe(false);
    expect(b.isTransactionActive).toBe(false);
  }, 20000);
});
