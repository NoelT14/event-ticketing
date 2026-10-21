import { getQueueToken } from '@nestjs/bullmq';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { RESERVATION_QUEUE } from '../src/reservation/reservation-queue.js';
import { ReservationService } from '../src/reservation/reservation.service.js';
import { createTestApp } from './create-test-app.js';
import { errorCode } from './support/race.js';

const PASSWORD = 'a-long-enough-password';
const UNKNOWN_ID = '11111111-1111-4111-8111-111111111111';

function isoIn(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

interface Account {
  id: string;
  token: string;
}

// Truncates payments, reservations, ticket_types, events, users, organizations.
describe('Reservation expiry (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let reservations: ReservationService;
  let queue: Queue;

  let admin: Account;
  let buyer: Account;

  let organization: string;
  let tier: string;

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

  async function publishedTier(quantityTotal: number): Promise<string> {
    const event = await request(app.getHttpServer())
      .post(`/api/v1/organizations/${organization}/events`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Alpha Live', startsAt: isoIn(10), endsAt: isoIn(11) })
      .expect(201);

    const created = await request(app.getHttpServer())
      .post(`/api/v1/events/${event.body.id}/ticket-types`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'General', priceCredits: 25, quantityTotal })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/events/${event.body.id}/publish`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(201);

    return created.body.id;
  }

  async function reserve(quantity: number): Promise<string> {
    const response = await request(app.getHttpServer())
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ ticketTypeId: tier, quantity })
      .expect(201);

    return response.body.id;
  }

  // Makes a reservation due without waiting out RESERVATION_TTL_MINUTES.
  async function backdate(id: string): Promise<void> {
    await dataSource.query(
      "UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [id],
    );
  }

  async function availableOf(tierId: string): Promise<number | undefined> {
    const rows: { quantity_available: number }[] = await dataSource.query(
      'SELECT quantity_available FROM ticket_types WHERE id = $1',
      [tierId],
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

  async function waitUntil(
    check: () => Promise<boolean>,
    timeoutMs = 5000,
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      if (await check()) {
        return true;
      }

      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    return false;
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
    reservations = app.get(ReservationService);
    queue = app.get<Queue>(getQueueToken(RESERVATION_QUEUE));
  });

  afterAll(async () => {
    await queue.drain(true);
    await app.close();
  });

  beforeEach(async () => {
    // Delayed jobs outlive a truncate, so they go too: a job left pointing at a
    // deleted row would be noise in the next test's logs.
    await queue.drain(true);

    await dataSource.query(
      'TRUNCATE TABLE payments, reservations, ticket_types, events, users, organizations CASCADE',
    );

    admin = await registerAndLogin('admin@example.com', 'ADMIN');
    buyer = await registerAndLogin('buyer@example.com');

    const created = await request(app.getHttpServer())
      .post('/api/v1/organizations')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Alpha' })
      .expect(201);

    organization = created.body.id;
    tier = await publishedTier(100);
  });

  describe('expireIfDue', () => {
    it('releases a due reservation and returns its inventory', async () => {
      const id = await reserve(3);

      expect(await availableOf(tier)).toBe(97);

      await backdate(id);

      expect(await reservations.expireIfDue(id)).toBe(true);
      expect(await statusOf(id)).toBe('EXPIRED');
      expect(await availableOf(tier)).toBe(100);
    });

    // The whole point of the phase: a second run must be a no-op.
    it('run twice returns the inventory exactly once', async () => {
      const id = await reserve(4);

      await backdate(id);

      expect(await reservations.expireIfDue(id)).toBe(true);
      expect(await reservations.expireIfDue(id)).toBe(false);

      expect(await availableOf(tier)).toBe(100);
    });

    it('leaves a confirmed reservation alone', async () => {
      const id = await reserve(2);

      await request(app.getHttpServer())
        .post(`/api/v1/reservations/${id}/confirm`)
        .set('Authorization', `Bearer ${buyer.token}`)
        .expect(201);

      // Due by the clock, but no longer PENDING.
      await backdate(id);

      expect(await reservations.expireIfDue(id)).toBe(false);
      expect(await statusOf(id)).toBe('CONFIRMED');
      expect(await availableOf(tier)).toBe(98);
    });

    it('leaves a cancelled reservation alone', async () => {
      const id = await reserve(2);

      await request(app.getHttpServer())
        .post(`/api/v1/reservations/${id}/cancel`)
        .set('Authorization', `Bearer ${buyer.token}`)
        .expect(201);

      await backdate(id);

      expect(await reservations.expireIfDue(id)).toBe(false);
      expect(await statusOf(id)).toBe('CANCELLED');
      // Cancelling already returned them; expiry must not return them again.
      expect(await availableOf(tier)).toBe(100);
    });

    it('leaves a reservation that is not due yet', async () => {
      const id = await reserve(2);

      expect(await reservations.expireIfDue(id)).toBe(false);
      expect(await statusOf(id)).toBe('PENDING');
      expect(await availableOf(tier)).toBe(98);
    });

    // Absence is not a failure: a job for a deleted reservation must not retry.
    it('returns false for an id that does not exist', async () => {
      expect(await reservations.expireIfDue(UNKNOWN_ID)).toBe(false);
    });

    it('under twenty concurrent runs, exactly one wins', async () => {
      const id = await reserve(5);

      await backdate(id);

      const outcomes = await Promise.all(
        Array.from({ length: 20 }, () => reservations.expireIfDue(id)),
      );

      expect(outcomes.filter((won) => won)).toHaveLength(1);
      expect(await availableOf(tier)).toBe(100);
    });
  });

  describe('inventory returned', () => {
    it('returns the reserved quantity, not one', async () => {
      const id = await reserve(7);

      await backdate(id);
      await reservations.expireIfDue(id);

      expect(await availableOf(tier)).toBe(100);
    });

    it('returns both quantities when two reservations expire', async () => {
      const first = await reserve(3);
      const second = await reserve(5);

      expect(await availableOf(tier)).toBe(92);

      await backdate(first);
      await backdate(second);

      expect(await reservations.expireIfDue(first)).toBe(true);
      expect(await reservations.expireIfDue(second)).toBe(true);

      expect(await availableOf(tier)).toBe(100);
    });

    // The net under the increment. If this ever fires from traffic it is a bug,
    // not contention, which is why the test provokes it directly.
    it('cannot be pushed above quantity_total', async () => {
      const failure = await dataSource
        .query(
          'UPDATE ticket_types SET quantity_available = quantity_total + 1 WHERE id = $1',
          [tier],
        )
        .then(
          () => undefined,
          (error: unknown) => error,
        );

      expect(errorCode(failure)).toBe('23514');
      expect(await availableOf(tier)).toBe(100);
    });
  });

  describe('sweepExpired', () => {
    // The reason this slice exists: recovery must not depend on Redis.
    it('releases a due reservation whose job was lost', async () => {
      const id = await reserve(6);

      await backdate(id);

      // Exactly the gap between the commit and queue.add: no job exists.
      await queue.drain(true);
      expect(await queue.getJob(`expire-${id}`)).toBeUndefined();

      expect(await reservations.sweepExpired()).toBe(1);
      expect(await statusOf(id)).toBe('EXPIRED');
      expect(await availableOf(tier)).toBe(100);
    });

    it('honours the batch limit', async () => {
      const ids = [await reserve(1), await reserve(1), await reserve(1)];

      for (const id of ids) {
        await backdate(id);
      }

      expect(await reservations.sweepExpired(2)).toBe(2);
      expect(await reservations.sweepExpired(2)).toBe(1);
      expect(await availableOf(tier)).toBe(100);
    });

    it('run twice does not return the inventory twice', async () => {
      const id = await reserve(8);

      await backdate(id);

      expect(await reservations.sweepExpired()).toBe(1);
      expect(await reservations.sweepExpired()).toBe(0);
      expect(await availableOf(tier)).toBe(100);
    });

    it('ignores reservations that are not due', async () => {
      const id = await reserve(2);

      expect(await reservations.sweepExpired()).toBe(0);
      expect(await statusOf(id)).toBe('PENDING');
      expect(await availableOf(tier)).toBe(98);
    });

    // The index was written in Phase 3 and used by nobody until now. Seeded
    // first: against an empty table the planner picks a sequential scan and the
    // assertion would prove nothing.
    it('uses reservations_status_expires_at_index', async () => {
      await dataSource.query(
        `INSERT INTO reservations (user_id, ticket_type_id, quantity, status, expires_at)
         SELECT $1, $2, 1, 'CONFIRMED', now() + interval '1 day'
           FROM generate_series(1, 3000)`,
        [buyer.id, tier],
      );
      await dataSource.query('ANALYZE reservations');

      const plan: { 'QUERY PLAN': string }[] = await dataSource.query(
        `EXPLAIN SELECT id FROM reservations
          WHERE status = 'PENDING' AND expires_at <= now()
          ORDER BY expires_at ASC
          LIMIT 100`,
      );

      const text = plan.map((row) => row['QUERY PLAN']).join('\n');

      expect(text).toContain('reservations_status_expires_at_index');
    });
  });

  describe('the queued job', () => {
    it('is scheduled by POST /reservations, delayed until expiry', async () => {
      const id = await reserve(2);

      const job = await queue.getJob(`expire-${id}`);

      expect(job).toBeDefined();
      expect(await queue.getJobState(`expire-${id}`)).toBe('delayed');
    });

    // End to end through BullMQ: promote the real job the producer created and
    // let the worker do the rest.
    it('expires the reservation once the worker runs it', async () => {
      const id = await reserve(3);

      await backdate(id);

      const job = await queue.getJob(`expire-${id}`);

      expect(job).toBeDefined();
      await job?.promote();

      const expired = await waitUntil(
        async () => (await statusOf(id)) === 'EXPIRED',
      );

      expect(expired).toBe(true);
      expect(await availableOf(tier)).toBe(100);
    });

    // A retried POST must not be able to queue a second expiry for one row.
    it('refuses a second job under the same deterministic id', async () => {
      const id = await reserve(1);

      await queue.add(
        'expire-reservation',
        { reservationId: id },
        {
          jobId: `expire-${id}`,
        },
      );

      const delayed = await queue.getDelayed();
      const mine = delayed.filter((job) => job.id === `expire-${id}`);

      expect(mine).toHaveLength(1);
    });
  });
});
