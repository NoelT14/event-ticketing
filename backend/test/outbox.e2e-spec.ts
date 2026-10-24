import confluent from '@confluentinc/kafka-javascript';
import { getQueueToken } from '@nestjs/bullmq';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { DataSource } from 'typeorm';
import type { EventEnvelope } from '../src/kafka/event-envelope.js';
import { KafkaService } from '../src/kafka/kafka.service.js';
import { DomainEvent } from '../src/outbox/domain-events.js';
import { OUTBOX_QUEUE, PUBLISH_OUTBOX } from '../src/outbox/outbox-queue.js';
import { MAX_ATTEMPTS, OutboxRelay } from '../src/outbox/outbox.relay.js';
import { OutboxService } from '../src/outbox/outbox.service.js';
import {
  RESERVATION_QUEUE,
  SWEEP_EXPIRED,
} from '../src/reservation/reservation-queue.js';
import { ReservationService } from '../src/reservation/reservation.service.js';
import { createTestApp } from './create-test-app.js';
import {
  closeTransactions,
  errorCode,
  openTransactions,
} from './support/race.js';

const PASSWORD = 'a-long-enough-password';
const { ErrorCodes, KafkaJSError } = confluent.KafkaJS;

function isoIn(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface Account {
  id: string;
  token: string;
}

interface OutboxState {
  event_type: string;
  aggregate_id: string;
  attempts: number;
  last_error: string | null;
  published: boolean;
  locked: boolean;
}

// Truncates outbox, inbox, ticket_type_sales, payments, reservations, ticket_types, events, users, organizations.
describe('Outbox (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let reservations: ReservationService;
  let relay: OutboxRelay;
  let kafka: KafkaService;
  let expiryQueue: Queue;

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

  async function reserve(
    quantity: number,
    ticketTypeId = tier,
  ): Promise<string> {
    const response = await request(app.getHttpServer())
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ ticketTypeId, quantity })
      .expect(201);

    return response.body.id;
  }

  async function backdate(id: string): Promise<void> {
    await dataSource.query(
      "UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [id],
    );
  }

  async function countOf(table: 'outbox' | 'reservations'): Promise<number> {
    const rows: { count: string }[] = await dataSource.query(
      `SELECT count(*) FROM ${table}`,
    );

    return Number(rows[0]?.count);
  }

  async function availableOf(tierId: string): Promise<number | undefined> {
    const rows: { quantity_available: number }[] = await dataSource.query(
      'SELECT quantity_available FROM ticket_types WHERE id = $1',
      [tierId],
    );

    return rows[0]?.quantity_available;
  }

  async function outboxState(): Promise<OutboxState[]> {
    return dataSource.query(
      `SELECT event_type, aggregate_id, attempts, last_error,
              published_at IS NOT NULL AS published,
              locked_until IS NOT NULL AS locked
         FROM outbox
        ORDER BY position`,
    );
  }

  // Records what the relay sends to Kafka, in order, and still sends it.
  function recordPublished(): string[] {
    const published: string[] = [];
    const publish = kafka.publish.bind(kafka);

    vi.spyOn(kafka, 'publish').mockImplementation((topic, message) => {
      const envelope: EventEnvelope = JSON.parse(String(message.value));

      published.push(`${envelope.eventType} ${envelope.aggregateId}`);

      return publish(topic, message);
    });

    return published;
  }

  async function explain(sql: string): Promise<string> {
    const plan: { 'QUERY PLAN': string }[] = await dataSource.query(
      `EXPLAIN ${sql}`,
    );

    return plan.map((row) => row['QUERY PLAN']).join('\n');
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
    reservations = app.get(ReservationService);
    relay = app.get(OutboxRelay);
    kafka = app.get(KafkaService);
    expiryQueue = app.get<Queue>(getQueueToken(RESERVATION_QUEUE));

    // A dev boot's relay or sweep would race this suite's own calls.
    await app
      .get<Queue>(getQueueToken(OUTBOX_QUEUE))
      .removeJobScheduler(PUBLISH_OUTBOX);
    await expiryQueue.removeJobScheduler(SWEEP_EXPIRED);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await expiryQueue.drain(true);
    await app.close();
  });

  beforeEach(async () => {
    await expiryQueue.drain(true);

    await dataSource.query(
      'TRUNCATE TABLE outbox, inbox, ticket_type_sales, payments, reservations, ticket_types, events, users, organizations CASCADE',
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

  describe('the table', () => {
    it('has no foreign key, by design', async () => {
      const rows: { count: string }[] = await dataSource.query(
        "SELECT count(*) FROM pg_constraint WHERE conrelid = 'outbox'::regclass AND contype = 'f'",
      );

      expect(Number(rows[0]?.count)).toBe(0);
    });

    it('refuses a negative attempt count', async () => {
      const failure = await dataSource
        .query(
          `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload, attempts)
           VALUES ('reservation', gen_random_uuid(), 'test.noop', '{}', -1)`,
        )
        .then(
          () => undefined,
          (error: unknown) => error,
        );

      expect(errorCode(failure)).toBe('23514');
    });

    // Seeded, or the planner picks a sequential scan and the assertion proves nothing.
    it('serves the relay from the partial index, and only with its predicate', async () => {
      await dataSource.query(
        `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload, published_at)
         SELECT 'reservation', gen_random_uuid(), 'test.noop', '{}', now()
           FROM generate_series(1, 3000)`,
      );
      await dataSource.query(
        `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
         SELECT 'reservation', gen_random_uuid(), 'test.noop', '{}'
           FROM generate_series(1, 5)`,
      );
      await dataSource.query('ANALYZE outbox');

      const claim = (predicate: string): string => `SELECT id FROM outbox
        WHERE ${predicate}
          AND attempts < 10
          AND (locked_until IS NULL OR locked_until < now())
        ORDER BY position
        LIMIT 50
        FOR UPDATE SKIP LOCKED`;

      expect(await explain(claim('published_at IS NULL'))).toContain(
        'outbox_unpublished_index',
      );
      expect(await explain(claim('true'))).not.toContain(
        'outbox_unpublished_index',
      );
    });
  });

  describe('written in the same transaction', () => {
    it('a reservation writes one ReservationCreated row, unpublished, ids only', async () => {
      const id = await reserve(2);

      const rows: unknown[] = await dataSource.query(
        'SELECT aggregate_type, aggregate_id, event_type, version, payload, published_at, attempts FROM outbox',
      );
      const expiry: { expires_at: Date }[] = await dataSource.query(
        'SELECT expires_at FROM reservations WHERE id = $1',
        [id],
      );

      expect(rows).toEqual([
        {
          aggregate_type: 'reservation',
          aggregate_id: id,
          event_type: DomainEvent.ReservationCreated,
          version: 1,
          payload: {
            reservationId: id,
            ticketTypeId: tier,
            userId: buyer.id,
            quantity: 2,
            expiresAt: expiry[0]?.expires_at.toISOString(),
          },
          published_at: null,
          attempts: 0,
        },
      ]);
    });

    it('a refused reservation writes nothing', async () => {
      const small = await publishedTier(1);

      await reserve(1, small);
      await request(app.getHttpServer())
        .post('/api/v1/reservations')
        .set('Authorization', `Bearer ${buyer.token}`)
        .send({ ticketTypeId: small, quantity: 1 })
        .expect(409);

      expect(await countOf('outbox')).toBe(1);
    });

    it('a transaction that fails after the outbox write takes the row with it', async () => {
      const outbox = app.get(OutboxService);
      const record = outbox.record.bind(outbox);

      vi.spyOn(outbox, 'record').mockImplementation(async (manager, event) => {
        await record(manager, event);
        throw new Error('fails after the outbox write');
      });

      await request(app.getHttpServer())
        .post('/api/v1/reservations')
        .set('Authorization', `Bearer ${buyer.token}`)
        .send({ ticketTypeId: tier, quantity: 2 })
        .expect(500);

      expect(await countOf('outbox')).toBe(0);
      expect(await countOf('reservations')).toBe(0);
      expect(await availableOf(tier)).toBe(100);
    });

    it('confirming writes PaymentCompleted once', async () => {
      const id = await reserve(2);

      for (const expected of [201, 409]) {
        await request(app.getHttpServer())
          .post(`/api/v1/reservations/${id}/confirm`)
          .set('Authorization', `Bearer ${buyer.token}`)
          .expect(expected);
      }

      const payments: { id: string }[] = await dataSource.query(
        'SELECT id FROM payments WHERE reservation_id = $1',
        [id],
      );
      const rows: unknown[] = await dataSource.query(
        'SELECT version, payload FROM outbox WHERE event_type = $1',
        [DomainEvent.PaymentCompleted],
      );

      expect(rows).toEqual([
        {
          version: 2,
          payload: {
            paymentId: payments[0]?.id,
            reservationId: id,
            userId: buyer.id,
            ticketTypeId: tier,
            quantity: 2,
            amountCredits: 50,
          },
        },
      ]);
    });

    it('expiring writes ReservationExpired once, however often it runs', async () => {
      const id = await reserve(3);

      await backdate(id);

      expect(await reservations.expireIfDue(id)).toBe(true);
      expect(await reservations.expireIfDue(id)).toBe(false);

      const rows: unknown[] = await dataSource.query(
        'SELECT payload FROM outbox WHERE event_type = $1',
        [DomainEvent.ReservationExpired],
      );

      expect(rows).toEqual([
        { payload: { reservationId: id, ticketTypeId: tier, quantity: 3 } },
      ]);
    });
  });

  describe('the relay', () => {
    it('publishes in order and marks each row', async () => {
      const first = await reserve(1);
      const second = await reserve(1);

      await backdate(first);
      await reservations.expireIfDue(first);

      const published = recordPublished();

      expect(await relay.publishBatch()).toBe(3);
      expect(published).toEqual([
        `${DomainEvent.ReservationCreated} ${first}`,
        `${DomainEvent.ReservationCreated} ${second}`,
        `${DomainEvent.ReservationExpired} ${first}`,
      ]);

      const rows: unknown[] = await dataSource.query(
        'SELECT published_at IS NOT NULL AS published, locked_until FROM outbox',
      );

      expect(rows).toEqual(
        Array(3).fill({ published: true, locked_until: null }),
      );
    });

    // The flake that found this: Docker's VM clock stepped back between two inserts.
    it('orders by insertion, not by the clock', async () => {
      const id = await reserve(1);

      await backdate(id);
      await reservations.expireIfDue(id);
      // What a database clock stepping back leaves behind.
      await dataSource.query(
        "UPDATE outbox SET created_at = created_at - interval '1 minute' WHERE event_type = $1",
        [DomainEvent.ReservationExpired],
      );

      const published = recordPublished();

      expect(await relay.publishBatch()).toBe(2);
      expect(published).toEqual([
        `${DomainEvent.ReservationCreated} ${id}`,
        `${DomainEvent.ReservationExpired} ${id}`,
      ]);
    });

    it('does not publish a marked row again', async () => {
      await reserve(1);

      expect(await relay.publishBatch()).toBe(1);
      expect(await relay.publishBatch()).toBe(0);
    });

    it('a failure holds back its own aggregate, not the others', async () => {
      const failing = await reserve(1);
      const healthy = await reserve(1);

      await backdate(failing);
      await reservations.expireIfDue(failing);

      const publish = kafka.publish.bind(kafka);

      // Kafka refuses the message itself, so it counts; a broker outage would not.
      vi.spyOn(kafka, 'publish').mockImplementation((topic, message) =>
        message.key === failing &&
        message.headers?.['event-type'] === DomainEvent.ReservationCreated
          ? Promise.reject(
              new KafkaJSError('Message too large', {
                code: ErrorCodes.ERR_MSG_SIZE_TOO_LARGE,
              }),
            )
          : publish(topic, message),
      );

      expect(await relay.publishBatch()).toBe(1);
      expect(await outboxState()).toEqual([
        {
          event_type: DomainEvent.ReservationCreated,
          aggregate_id: failing,
          attempts: 1,
          last_error: 'Message too large',
          published: false,
          locked: false,
        },
        {
          event_type: DomainEvent.ReservationCreated,
          aggregate_id: healthy,
          attempts: 0,
          last_error: null,
          published: true,
          locked: false,
        },
        // Held back, not failed: no attempt counted, lease released.
        {
          event_type: DomainEvent.ReservationExpired,
          aggregate_id: failing,
          attempts: 0,
          last_error: null,
          published: false,
          locked: false,
        },
      ]);

      vi.restoreAllMocks();

      const published = recordPublished();

      expect(await relay.publishBatch()).toBe(2);
      expect(published).toEqual([
        `${DomainEvent.ReservationCreated} ${failing}`,
        `${DomainEvent.ReservationExpired} ${failing}`,
      ]);
    });

    it('two relays never publish the same row', async () => {
      await dataSource.query(
        `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
         SELECT 'reservation', gen_random_uuid(), 'test.noop', jsonb_build_object('n', n)
           FROM generate_series(1, 40) AS n`,
      );

      const seen: number[] = [];
      let second: Promise<number> | undefined;

      // The second relay starts mid-batch, after the first one's claim committed:
      // only the lease keeps it off those rows.
      vi.spyOn(kafka, 'publish').mockImplementation(async (_topic, message) => {
        const envelope: EventEnvelope = JSON.parse(String(message.value));

        seen.push(Number(envelope.payload.n));
        second ??= relay.publishBatch(20);
        await sleep(10);
      });

      const first = await relay.publishBatch(20);

      expect([first, await second]).toEqual([20, 20]);
      expect(seen).toHaveLength(40);
      expect(new Set(seen).size).toBe(40);
    });

    it('skips rows another relay holds instead of waiting for them', async () => {
      await reserve(1);

      const [holder] = await openTransactions(dataSource, 1);

      try {
        await holder.query('SELECT id FROM outbox FOR UPDATE');

        const outcome = await Promise.race([
          relay.publishBatch(),
          sleep(2000).then(() => 'blocked' as const),
        ]);

        expect(outcome).toBe(0);
      } finally {
        await closeTransactions([holder]);
      }

      expect(await relay.publishBatch()).toBe(1);
    });

    // The guarantee: a relay that dies after claiming loses nothing.
    it('a row claimed by a relay that died comes back when its lease runs out', async () => {
      const id = await reserve(2);

      await dataSource.query(
        "UPDATE outbox SET locked_until = now() + interval '30 seconds'",
      );

      const published = recordPublished();

      expect(await relay.publishBatch()).toBe(0);
      expect(published).toEqual([]);

      await dataSource.query(
        "UPDATE outbox SET locked_until = now() - interval '1 second'",
      );

      expect(await relay.publishBatch()).toBe(1);
      expect(published).toEqual([`${DomainEvent.ReservationCreated} ${id}`]);
    });

    it('skips rows past the attempt limit', async () => {
      await dataSource.query(
        `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload, attempts)
         VALUES ('reservation', gen_random_uuid(), 'test.noop', '{}', $1),
                ('reservation', gen_random_uuid(), 'test.noop', '{}', $2)`,
        [MAX_ATTEMPTS, MAX_ATTEMPTS - 1],
      );

      expect(await relay.publishBatch()).toBe(1);

      const rows: unknown[] = await dataSource.query(
        'SELECT attempts, published_at IS NOT NULL AS published FROM outbox ORDER BY attempts',
      );

      expect(rows).toEqual([
        { attempts: MAX_ATTEMPTS - 1, published: true },
        { attempts: MAX_ATTEMPTS, published: false },
      ]);
    });
  });

  describe('purge', () => {
    it('removes published rows older than seven days, and nothing else', async () => {
      await dataSource.query(
        `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload, published_at, created_at)
         VALUES ('reservation', gen_random_uuid(), 'old', '{}', now() - interval '8 days', now() - interval '8 days'),
                ('reservation', gen_random_uuid(), 'recent', '{}', now() - interval '1 day', now() - interval '1 day'),
                ('reservation', gen_random_uuid(), 'stuck', '{}', NULL, now() - interval '30 days')`,
      );

      expect(await app.get(OutboxService).purgePublished()).toBe(1);

      const rows: unknown[] = await dataSource.query(
        'SELECT event_type FROM outbox ORDER BY event_type',
      );

      expect(rows).toEqual([{ event_type: 'recent' }, { event_type: 'stuck' }]);
    });
  });
});
