import confluent from '@confluentinc/kafka-javascript';
import { getQueueToken } from '@nestjs/bullmq';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { DataSource, EntityManager } from 'typeorm';
import {
  type EventEnvelope,
  PoisonMessageError,
} from '../src/kafka/event-envelope.js';
import { KafkaService } from '../src/kafka/kafka.service.js';
import { DomainEvent } from '../src/outbox/domain-events.js';
import { OUTBOX_QUEUE, PUBLISH_OUTBOX } from '../src/outbox/outbox-queue.js';
import { OutboxRelay } from '../src/outbox/outbox.relay.js';
import { ReservationExpiryConsumer } from '../src/reservation/reservation-expiry.consumer.js';
import {
  RESERVATION_QUEUE,
  SWEEP_EXPIRED,
} from '../src/reservation/reservation-queue.js';
import { ReservationService } from '../src/reservation/reservation.service.js';
import { TicketSalesProjector } from '../src/sales/ticket-sales.projector.js';
import { createTestApp } from './create-test-app.js';
import { header, readTopic, type Received } from './support/kafka.js';

const PASSWORD = 'a-long-enough-password';
const { ErrorCodes, KafkaJSError } = confluent.KafkaJS;

function isoIn(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function byKey(key: string): (received: Received) => boolean {
  return (received) => received.message.key?.toString() === key;
}

interface Account {
  id: string;
  token: string;
}

interface OutboxRow {
  id: string;
  event_type: string;
  version: number;
  created_at: Date;
  aggregate_id: string;
  payload: Record<string, unknown>;
}

// Truncates outbox, inbox, ticket_type_sales, payments, reservations, ticket_types, events, users, organizations.
describe('Kafka (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let reservations: ReservationService;
  let relay: OutboxRelay;
  let kafka: KafkaService;
  let expiry: ReservationExpiryConsumer;
  let projector: TicketSalesProjector;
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

  async function reserve(quantity: number): Promise<string> {
    const response = await request(app.getHttpServer())
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ ticketTypeId: tier, quantity })
      .expect(201);

    return response.body.id;
  }

  async function confirm(id: string): Promise<void> {
    await request(app.getHttpServer())
      .post(`/api/v1/reservations/${id}/confirm`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(201);
  }

  async function backdate(id: string): Promise<void> {
    await dataSource.query(
      "UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [id],
    );
  }

  // The envelope the relay would send for this outbox row, for calling a consumer directly.
  async function envelopeFor(
    aggregateId: string,
    eventType: string,
  ): Promise<EventEnvelope> {
    const rows: OutboxRow[] = await dataSource.query(
      `SELECT id, event_type, version, created_at, aggregate_id, payload
         FROM outbox WHERE aggregate_id = $1 AND event_type = $2`,
      [aggregateId, eventType],
    );
    const row = rows[0];

    if (row === undefined) {
      throw new Error(`No ${eventType} for ${aggregateId}`);
    }

    return {
      eventId: row.id,
      eventType: row.event_type,
      version: row.version,
      occurredAt: row.created_at.toISOString(),
      aggregateId: row.aggregate_id,
      payload: row.payload,
    };
  }

  async function salesOf(tierId: string): Promise<unknown[]> {
    return dataSource.query(
      'SELECT tickets_sold, credits_earned FROM ticket_type_sales WHERE ticket_type_id = $1',
      [tierId],
    );
  }

  async function jobScheduled(id: string, timeoutMs = 20000): Promise<boolean> {
    return waitUntil(
      async () => (await expiryQueue.getJobState(`expire-${id}`)) === 'delayed',
      timeoutMs,
    );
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

      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    return false;
  }

  beforeAll(async () => {
    app = await createTestApp();
    dataSource = app.get(DataSource);
    reservations = app.get(ReservationService);
    relay = app.get(OutboxRelay);
    kafka = app.get(KafkaService);
    expiry = app.get(ReservationExpiryConsumer);
    projector = app.get(TicketSalesProjector);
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

  describe('the relay', () => {
    it('publishes the envelope, keyed by the reservation', async () => {
      const id = await reserve(2);

      expect(await relay.publishBatch()).toBe(1);

      const expected = await envelopeFor(id, DomainEvent.ReservationCreated);
      const mine = (
        await readTopic(kafka, kafka.eventsTopic, (received) =>
          received.some(byKey(id)),
        )
      ).filter(byKey(id));

      expect(mine).toHaveLength(1);
      expect(JSON.parse(String(mine[0].message.value))).toEqual(expected);
      expect(header(mine[0].message, 'event-type')).toBe(
        DomainEvent.ReservationCreated,
      );
      expect(header(mine[0].message, 'event-version')).toBe('1');
    }, 30000);

    it("keeps one reservation's events on one partition, in order", async () => {
      const id = await reserve(1);

      await backdate(id);
      await reservations.expireIfDue(id);

      expect(await relay.publishBatch()).toBe(2);

      const mine = (
        await readTopic(
          kafka,
          kafka.eventsTopic,
          (received) => received.filter(byKey(id)).length >= 2,
        )
      ).filter(byKey(id));

      expect(new Set(mine.map((received) => received.partition)).size).toBe(1);
      expect(
        mine.map((received) => header(received.message, 'event-type')),
      ).toEqual([
        DomainEvent.ReservationCreated,
        DomainEvent.ReservationExpired,
      ]);
    }, 30000);

    // A broker outage must not spend attempts: the events are fine, Kafka is not.
    it('stops the batch on a broker failure without counting attempts', async () => {
      await reserve(1);
      await reserve(1);

      vi.spyOn(kafka, 'publish').mockRejectedValue(
        new KafkaJSError('Message timed out', {
          code: ErrorCodes.ERR__MSG_TIMED_OUT,
        }),
      );

      expect(await relay.publishBatch()).toBe(0);

      const rows: unknown[] = await dataSource.query(
        `SELECT attempts, last_error,
                published_at IS NOT NULL AS published,
                locked_until IS NOT NULL AS locked
           FROM outbox`,
      );

      expect(rows).toEqual(
        Array(2).fill({
          attempts: 0,
          last_error: null,
          published: false,
          locked: false,
        }),
      );

      vi.restoreAllMocks();

      expect(await relay.publishBatch()).toBe(2);
    });

    it('counts an attempt when Kafka refuses the message itself', async () => {
      const refused = await reserve(1);
      const other = await reserve(1);
      const publish = kafka.publish.bind(kafka);

      vi.spyOn(kafka, 'publish').mockImplementation((topic, message) =>
        message.key === refused
          ? Promise.reject(
              new KafkaJSError('Message too large', {
                code: ErrorCodes.ERR_MSG_SIZE_TOO_LARGE,
              }),
            )
          : publish(topic, message),
      );

      expect(await relay.publishBatch()).toBe(1);

      const rows: unknown[] = await dataSource.query(
        `SELECT aggregate_id, attempts, last_error,
                published_at IS NOT NULL AS published
           FROM outbox ORDER BY position`,
      );

      expect(rows).toEqual([
        {
          aggregate_id: refused,
          attempts: 1,
          last_error: 'Message too large',
          published: false,
        },
        { aggregate_id: other, attempts: 0, last_error: null, published: true },
      ]);
    });
  });

  describe('the expiry consumer', () => {
    it('schedules the expiry job from the Kafka message', async () => {
      const id = await reserve(2);

      await relay.publishBatch();

      expect(await jobScheduled(id)).toBe(true);
    }, 30000);

    it('schedules one job however often the message arrives', async () => {
      const id = await reserve(2);
      const envelope = await envelopeFor(id, DomainEvent.ReservationCreated);

      await expiry.handle(envelope);
      await expiry.handle(envelope);

      const delayed = await expiryQueue.getDelayed();

      expect(
        delayed.filter((job) => job.data.reservationId === id),
      ).toHaveLength(1);
    });

    it('treats an unsupported version as poison', async () => {
      const id = await reserve(1);
      const envelope = await envelopeFor(id, DomainEvent.ReservationCreated);

      await expect(expiry.handle({ ...envelope, version: 99 })).rejects.toThrow(
        PoisonMessageError,
      );
    });

    it('retries a transient failure, then succeeds', async () => {
      const id = await reserve(1);

      vi.spyOn(expiryQueue, 'add').mockRejectedValueOnce(
        new Error('Connection is closed.'),
      );

      await relay.publishBatch();

      expect(await jobScheduled(id)).toBe(true);
    }, 30000);

    // Dead-lettered and committed, so the partition behind it moves on.
    it('dead-letters what its retries cannot fix, then moves on', async () => {
      const failing = await reserve(1);

      vi.spyOn(expiryQueue, 'add').mockRejectedValue(
        new Error('Connection is closed.'),
      );

      await relay.publishBatch();

      const dead = (
        await readTopic(kafka, kafka.deadLetterTopic, (received) =>
          received.some(byKey(failing)),
        )
      ).filter(byKey(failing));

      expect(dead).toHaveLength(1);
      expect(header(dead[0].message, 'x-consumer-group')).toBe(
        'reservation-expiry',
      );
      expect(header(dead[0].message, 'x-error')).toBe('Connection is closed.');
      expect(header(dead[0].message, 'x-original-topic')).toBe(
        kafka.eventsTopic,
      );

      vi.restoreAllMocks();

      const next = await reserve(1);

      // Same key, so the same partition as the dead-lettered message.
      await kafka.publish(kafka.eventsTopic, {
        key: failing,
        value: JSON.stringify(
          await envelopeFor(next, DomainEvent.ReservationCreated),
        ),
      });

      expect(await jobScheduled(next)).toBe(true);
    }, 45000);

    it('does not hang on a queue.add that never settles', async () => {
      const id = await reserve(1);

      vi.spyOn(expiryQueue, 'add').mockReturnValue(
        new Promise<never>(() => undefined),
      );

      await relay.publishBatch();

      const dead = (
        await readTopic(kafka, kafka.deadLetterTopic, (received) =>
          received.some(byKey(id)),
        )
      ).filter(byKey(id));

      expect(header(dead[0].message, 'x-error')).toContain('timed out');
    }, 45000);
  });

  describe('poison messages', () => {
    it('dead-letters a message that is not JSON, once per group', async () => {
      const key = `poison-${randomUUID()}`;

      await kafka.publish(kafka.eventsTopic, { key, value: 'not json' });

      const dead = (
        await readTopic(
          kafka,
          kafka.deadLetterTopic,
          (received) => received.filter(byKey(key)).length >= 2,
        )
      ).filter(byKey(key));

      expect(
        dead
          .map((received) => header(received.message, 'x-consumer-group'))
          .sort(),
      ).toEqual(['reservation-expiry', 'ticket-sales']);
      expect(
        dead.every(
          (received) =>
            header(received.message, 'x-error') === 'Message is not JSON',
        ),
      ).toBe(true);
      expect(String(dead[0].message.value)).toBe('not json');
    }, 30000);
  });

  describe('the sales projection', () => {
    it('counts a confirmed payment, end to end', async () => {
      const id = await reserve(2);

      await confirm(id);

      expect(await relay.publishBatch()).toBe(2);
      expect(
        await waitUntil(async () => (await salesOf(tier)).length === 1, 20000),
      ).toBe(true);
      expect(await salesOf(tier)).toEqual([
        { tickets_sold: 2, credits_earned: 50 },
      ]);
    }, 30000);

    it('counts a redelivered payment once', async () => {
      const id = await reserve(2);

      await confirm(id);

      const envelope = await envelopeFor(id, DomainEvent.PaymentCompleted);

      await projector.handle(envelope);
      await projector.handle(envelope);

      expect(await salesOf(tier)).toEqual([
        { tickets_sold: 2, credits_earned: 50 },
      ]);
      expect(
        await dataSource.query('SELECT consumer, event_id FROM inbox'),
      ).toEqual([{ consumer: 'ticket-sales', event_id: envelope.eventId }]);
    });

    // A failed effect must take its inbox row with it, or the retry would be skipped as a duplicate.
    it('rolls the inbox row back with a failed effect', async () => {
      const id = await reserve(2);

      await confirm(id);

      const envelope = await envelopeFor(id, DomainEvent.PaymentCompleted);

      vi.spyOn(EntityManager.prototype, 'query').mockRejectedValueOnce(
        new Error('connection lost'),
      );

      await expect(projector.handle(envelope)).rejects.toThrow(
        'connection lost',
      );
      expect(await dataSource.query('SELECT event_id FROM inbox')).toEqual([]);

      await projector.handle(envelope);

      expect(await salesOf(tier)).toEqual([
        { tickets_sold: 2, credits_earned: 50 },
      ]);
    });

    it('upcasts a v1 payment from its reservation', async () => {
      const id = await reserve(3);

      await confirm(id);

      const envelope = await envelopeFor(id, DomainEvent.PaymentCompleted);

      // The v1 shape: no ticketTypeId, no quantity.
      await projector.handle({
        ...envelope,
        version: 1,
        payload: {
          paymentId: envelope.payload.paymentId,
          reservationId: id,
          userId: buyer.id,
          amountCredits: 75,
        },
      });

      expect(await salesOf(tier)).toEqual([
        { tickets_sold: 3, credits_earned: 75 },
      ]);
    });

    it('treats an unsupported version as poison', async () => {
      const id = await reserve(1);

      await confirm(id);

      const envelope = await envelopeFor(id, DomainEvent.PaymentCompleted);

      await expect(
        projector.handle({ ...envelope, version: 3 }),
      ).rejects.toThrow(PoisonMessageError);
    });
  });
});
