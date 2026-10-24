import { ConflictException } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource, type EntityManager } from 'typeorm';
import { TicketType } from '../src/ticket-type/ticket-type.entity.js';
import { ReservationService } from '../src/reservation/reservation.service.js';
import { TicketTypeService } from '../src/ticket-type/ticket-type.service.js';
import { Role } from '../src/users/role.js';
import { createTestApp } from './create-test-app.js';
import { race, type RaceOutcome } from './support/race.js';

const PASSWORD = 'a-long-enough-password';
const ATTEMPTS = 20;
const MAX_OPTIMISTIC_ATTEMPTS = 20;

function isoIn(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * The three strategies the spec asks to compare, run through one harness
 * against real Postgres. Only the first is production code; the other two live
 * here because the comparison is the deliverable, not a second implementation.
 */
describe('Concurrency strategies (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let reservations: ReservationService;
  let ticketTypes: TicketTypeService;
  let adminId: string;

  let adminToken: string;
  let eventId: string;
  let buyerIds: string[] = [];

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

  async function addTier(name: string, quantityTotal: number): Promise<string> {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/events/${eventId}/ticket-types`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name, priceCredits: 10, quantityTotal })
      .expect(201);

    return response.body.id;
  }

  async function availableOf(id: string): Promise<number | undefined> {
    const rows: { quantity_available: number }[] = await dataSource.query(
      'SELECT quantity_available FROM ticket_types WHERE id = $1',
      [id],
    );

    return rows[0]?.quantity_available;
  }

  async function countReservations(tierId: string): Promise<string> {
    const rows: { count: string }[] = await dataSource.query(
      'SELECT count(*)::text AS count FROM reservations WHERE ticket_type_id = $1',
      [tierId],
    );

    return rows[0].count;
  }

  // A. The chosen strategy, exercised through the real service.
  async function raceTheService(
    ticketTypeId: string,
    quantity: number,
  ): Promise<RaceOutcome<unknown>> {
    const settled = await Promise.allSettled(
      buyerIds.map((userId) =>
        reservations.createForCaller(userId, { ticketTypeId, quantity }),
      ),
    );

    return {
      fulfilled: settled
        .filter((r) => r.status === 'fulfilled')
        .map((r) => (r as PromiseFulfilledResult<unknown>).value),
      rejected: settled
        .filter((r) => r.status === 'rejected')
        .map((r) => (r as PromiseRejectedResult).reason),
    };
  }

  // B. Pessimistic. Take the lock, then decide. This is the read-compute-write
  // of the baseline suite, made correct by FOR UPDATE alone.
  async function pessimisticReserve(
    manager: EntityManager,
    ticketTypeId: string,
    quantity: number,
  ): Promise<void> {
    // No `tables` option: this lookup joins nothing, so nothing extra is
    // locked. A version that filtered on the event's status would need
    // `tables: ['ticket_types']` to keep FOR UPDATE off the joined events row.
    const ticketType = await manager.findOne(TicketType, {
      where: { id: ticketTypeId },
      lock: { mode: 'pessimistic_write' },
    });

    if (ticketType === null) {
      throw new ConflictException('Ticket type not found');
    }

    if (ticketType.quantityAvailable < quantity) {
      throw new ConflictException('Not enough tickets left');
    }

    await manager.update(
      TicketType,
      { id: ticketTypeId },
      { quantityAvailable: ticketType.quantityAvailable - quantity },
    );
  }

  // C. Optimistic. Compare-and-swap on the value we read, then retry. Each
  // attempt is its own transaction, so this cannot live inside one.
  async function optimisticReserve(
    ticketTypeId: string,
    quantity: number,
  ): Promise<number> {
    for (let attempt = 1; attempt <= MAX_OPTIMISTIC_ATTEMPTS; attempt += 1) {
      const seen = await availableOf(ticketTypeId);

      if (seen === undefined || seen < quantity) {
        throw new ConflictException('Not enough tickets left');
      }

      const { affected } = await dataSource
        .createQueryBuilder()
        .update(TicketType)
        .set({ quantityAvailable: seen - quantity })
        .where('id = :id')
        .andWhere('quantity_available = :seen')
        .setParameters({ id: ticketTypeId, seen })
        .execute();

      if (affected === 1) {
        return attempt;
      }
      // Somebody moved it. Everything we computed is stale; start over.
    }

    throw new ConflictException('Too much contention, try again');
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
    reservations = app.get(ReservationService);
    ticketTypes = app.get(TicketTypeService);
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
    adminId = admin.id;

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
      .send({ name: 'The Drop', startsAt: isoIn(10), endsAt: isoIn(11) })
      .expect(201);

    eventId = event.body.id;

    // Publishing needs a tier, and this one is never raced against.
    await addTier('Warmup', 500);

    await request(app.getHttpServer())
      .post(`/api/v1/events/${eventId}/publish`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(201);
  });

  describe('A — atomic conditional UPDATE (the chosen strategy)', () => {
    it('gives exactly one winner out of twenty concurrent buyers', async () => {
      const tier = await addTier('Last One', 1);

      const outcome = await raceTheService(tier, 1);

      expect(outcome.fulfilled).toHaveLength(1);
      expect(outcome.rejected).toHaveLength(ATTEMPTS - 1);

      for (const error of outcome.rejected) {
        expect(error).toBeInstanceOf(ConflictException);
      }

      await expect(availableOf(tier)).resolves.toBe(0);
      await expect(countReservations(tier)).resolves.toBe('1');
    });

    it('sells every ticket and not one more', async () => {
      const tier = await addTier('Ten Left', 10);

      const outcome = await raceTheService(tier, 1);

      expect(outcome.fulfilled).toHaveLength(10);
      expect(outcome.rejected).toHaveLength(ATTEMPTS - 10);

      await expect(availableOf(tier)).resolves.toBe(0);
      await expect(countReservations(tier)).resolves.toBe('10');
    });

    it('writes no reservation for a buyer it refused', async () => {
      const tier = await addTier('Three Left', 3);

      await raceTheService(tier, 1);

      // The decrement and the reservation row are in one transaction, so a
      // refusal cannot leave a reservation holding nothing.
      await expect(countReservations(tier)).resolves.toBe('3');
    });

    it('never drives the counter negative', async () => {
      const tier = await addTier('Five Left', 5);

      await raceTheService(tier, 2);

      const available = await availableOf(tier);

      expect(available).toBeGreaterThanOrEqual(0);
      expect(available).toBe(1); // two winners at 2 each, then nobody fits
    });
  });

  describe('B — pessimistic FOR UPDATE (comparison only)', () => {
    it('is also correct: one winner, no oversell', async () => {
      const tier = await addTier('Last One', 1);

      const outcome = await race(dataSource, ATTEMPTS, (manager) =>
        pessimisticReserve(manager, tier, 1),
      );

      expect(outcome.fulfilled).toHaveLength(1);
      expect(outcome.rejected).toHaveLength(ATTEMPTS - 1);
      await expect(availableOf(tier)).resolves.toBe(0);
    });

    it('serialises every buyer on the row, winners and losers alike', async () => {
      const tier = await addTier('Ten Left', 10);

      const outcome = await race(dataSource, ATTEMPTS, (manager) =>
        pessimisticReserve(manager, tier, 1),
      );

      expect(outcome.fulfilled).toHaveLength(10);
      await expect(availableOf(tier)).resolves.toBe(0);
    });
  });

  // The organizer is the second writer to the same hot row. Phase 3 flagged it
  // and Phase 4's reservation fix did not cover it: the capacity edit was still
  // read-compute-write-absolute, the exact Form 1 of the baseline suite.
  describe('the capacity edit races the buyers', () => {
    it('keeps what is already sold when an edit lands mid-drop', async () => {
      const tier = await addTier('Balcony', 500);

      // 80 already gone before anyone touches capacity.
      await dataSource.query(
        'UPDATE ticket_types SET quantity_available = quantity_total - 80 WHERE id = $1',
        [tier],
      );

      // The organizer opens the balcony while ten more buyers come in.
      const edit = ticketTypes.updateForCaller(
        tier,
        { id: adminId, role: Role.Admin, organizationId: null },
        { quantityTotal: 600 },
      );

      const buys = buyerIds
        .slice(0, 10)
        .map((userId) =>
          reservations.createForCaller(userId, {
            ticketTypeId: tier,
            quantity: 1,
          }),
        );

      await Promise.all([edit, ...buys]);

      // 90 sold against a 600 total, in either order the two can interleave.
      // The pre-Phase-4 code gave 520 here: ten tickets conjured back.
      await expect(availableOf(tier)).resolves.toBe(510);
      await expect(countReservations(tier)).resolves.toBe('10');
    });

    it('never lets the edit invent tickets that were already sold', async () => {
      const tier = await addTier('Balcony', 100);

      await dataSource.query(
        'UPDATE ticket_types SET quantity_available = quantity_total - 40 WHERE id = $1',
        [tier],
      );

      const edit = ticketTypes.updateForCaller(
        tier,
        { id: adminId, role: Role.Admin, organizationId: null },
        { quantityTotal: 120 },
      );

      const buys = buyerIds
        .slice(0, 5)
        .map((userId) =>
          reservations.createForCaller(userId, {
            ticketTypeId: tier,
            quantity: 1,
          }),
        );

      await Promise.all([edit, ...buys]);

      const rows: { total: number; available: number }[] =
        await dataSource.query(
          'SELECT quantity_total AS total, quantity_available AS available FROM ticket_types WHERE id = $1',
          [tier],
        );

      // The invariant, stated directly: sold is 45 and nothing can change that.
      expect(rows[0].total - rows[0].available).toBe(45);
    });
  });

  describe('C — optimistic compare-and-swap (comparison only)', () => {
    it('is correct, but the losers have to replay', async () => {
      const tier = await addTier('Ten Left', 10);

      const settled = await Promise.allSettled(
        Array.from({ length: ATTEMPTS }, () => optimisticReserve(tier, 1)),
      );

      const attemptsTaken = settled
        .filter((r) => r.status === 'fulfilled')
        .map((r) => (r as PromiseFulfilledResult<number>).value);

      expect(attemptsTaken).toHaveLength(10);
      await expect(availableOf(tier)).resolves.toBe(0);

      // The cost the table in the doc records: somebody went round more than
      // once, which the conditional UPDATE never does.
      expect(Math.max(...attemptsTaken)).toBeGreaterThan(1);
    });

    it('still never oversells', async () => {
      const tier = await addTier('Last One', 1);

      await Promise.allSettled(
        Array.from({ length: ATTEMPTS }, () => optimisticReserve(tier, 1)),
      );

      await expect(availableOf(tier)).resolves.toBe(0);
    });
  });
});
