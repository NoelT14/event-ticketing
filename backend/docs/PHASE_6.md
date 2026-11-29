# Faza 6 — Punë në sfond

Kodi i çdo fajli të fazës, siç është në burim (`a5b8cfd`). Arsyetimi: `git show a5b8cfd:backend/docs/PHASE_6.md`.

## 1. `backend/src/reservation/reservation-queue.ts`

```ts
export const RESERVATION_QUEUE = 'reservations';
export const EXPIRE_RESERVATION = 'expire-reservation';

export const SWEEP_EXPIRED = 'sweep-expired';
export const EXPIRY_PRIORITY = 1;
export const SWEEP_PRIORITY = 5;

export interface ExpireReservationJob {
  reservationId: string;
}
```

## 2. `backend/src/reservation/reservation.service.ts`

```ts
import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, LessThanOrEqual } from 'typeorm';
import { appConfig } from '../config/app.config.js';
import { EventStatus } from '../event/events-status.js';
import { Payment } from '../payment/payment.entity.js';
import { TicketType } from '../ticket-type/ticket-type.entity.js';
import { User } from '../users/user.entity.js';
import type { CreateReservationDto } from './dto/reservation.dto.js';
import { Reservation } from './reservation.entity.js';
import { ReservationStatus } from './reservation-status.js';
import {
  EXPIRE_RESERVATION,
  EXPIRY_PRIORITY,
  RESERVATION_QUEUE,
} from './reservation-queue.js';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';

const RESERVATION_NOT_FOUND = 'Reservation not found';
const TICKET_TYPE_NOT_FOUND = 'Ticket type not found';
const QUEUE_ADD_TIMEOUT_MS = 1000;

@Injectable()
export class ReservationService {
  private readonly logger = new Logger(ReservationService.name);

  constructor(
    @InjectRepository(Reservation)
    private readonly reservationsRepo: Repository<Reservation>,
    private readonly dataSource: DataSource,
    @Inject(appConfig.KEY)
    private readonly appConfiguration: ConfigType<typeof appConfig>,
    @InjectQueue(RESERVATION_QUEUE)
    private readonly expiryQueue: Queue,
  ) {}

  async createForCaller(
    userId: string,
    dto: CreateReservationDto,
  ): Promise<Reservation> {
    const reservation = await this.dataSource.transaction(async (manager) => {
      const ticketType = await manager.findOne(TicketType, {
        where: {
          id: dto.ticketTypeId,
          event: { status: EventStatus.Published },
        },
      });

      if (ticketType === null) {
        throw new NotFoundException(TICKET_TYPE_NOT_FOUND);
      }

      // The guard lives in the WHERE, so Postgres decides under the row lock.
      // affected === 0 is the sold-out answer, not an error.
      const { affected } = await manager
        .createQueryBuilder()
        .update(TicketType)
        .set({ quantityAvailable: () => 'quantity_available - :quantity' })
        .where('id = :id')
        .andWhere('quantity_available >= :quantity')
        .setParameters({ id: ticketType.id, quantity: dto.quantity })
        .execute();

      if (affected === 0) {
        throw new ConflictException('Not enough tickets left');
      }

      return manager.save(
        manager.create(Reservation, {
          userId,
          ticketTypeId: ticketType.id,
          quantity: dto.quantity,
          status: ReservationStatus.Pending,
          expiresAt: new Date(
            Date.now() +
              this.appConfiguration.reservationTtlMinutes * 60 * 1000,
          ),
        }),
      );
    });

    try {
      await this.scheduleExpiry(reservation);
    } catch (error: unknown) {
      // Already committed: a 500 here invites a retry that holds a second batch.
      this.logger.error(
        `Expiry job not queued for reservation ${reservation.id}; the sweep will release it`,
        error instanceof Error ? error.stack : String(error),
      );
    }

    return reservation;
  }

  async listForCaller(
    userId: string,
    limit: number,
    offset: number,
  ): Promise<[Reservation[], number]> {
    return this.reservationsRepo.findAndCount({
      where: { userId },
      order: { createdAt: 'DESC', id: 'ASC' },
      take: limit,
      skip: offset,
    });
  }

  async cancelForCaller(id: string, userId: string): Promise<Reservation> {
    return this.dataSource.transaction(async (manager) => {
      const reservation = await manager.findOne(Reservation, {
        where: { id, userId },
        lock: { mode: 'pessimistic_write' },
      });

      if (reservation === null) {
        throw new NotFoundException(RESERVATION_NOT_FOUND);
      }

      if (reservation.status !== ReservationStatus.Pending) {
        throw new ConflictException(
          'Only a pending reservation can be cancelled',
        );
      }

      await manager.increment(
        TicketType,
        { id: reservation.ticketTypeId },
        'quantityAvailable',
        reservation.quantity,
      );

      reservation.status = ReservationStatus.Cancelled;

      return manager.save(reservation);
    });
  }

  async confirmForCaller(
    id: string,
    userId: string,
  ): Promise<{ reservation: Reservation; payment: Payment }> {
    return this.dataSource.transaction(async (manager) => {
      const reservation = await manager.findOne(Reservation, {
        where: { id, userId },
        lock: { mode: 'pessimistic_write' },
      });

      if (reservation === null) {
        throw new NotFoundException(RESERVATION_NOT_FOUND);
      }

      if (reservation.status !== ReservationStatus.Pending) {
        throw new ConflictException(
          'Only a pending reservation can be confirmed',
        );
      }

      if (reservation.expiresAt.getTime() <= Date.now()) {
        throw new ConflictException('Reservation has expired');
      }

      const ticketType = await manager.findOneByOrFail(TicketType, {
        id: reservation.ticketTypeId,
      });

      const amountCredits = ticketType.priceCredits * reservation.quantity;

      // Guarded and atomic: the form Phase 4 will give the inventory decrement.
      const { affected } = await manager
        .createQueryBuilder()
        .update(User)
        .set({ credits: () => 'credits - :amount' })
        .where('id = :userId')
        .andWhere('credits >= :amount')
        .setParameters({ userId, amount: amountCredits })
        .execute();

      if (affected === 0) {
        throw new ConflictException('Not enough credits');
      }

      const payment = await manager.save(
        manager.create(Payment, {
          reservationId: reservation.id,
          userId,
          amountCredits,
        }),
      );

      reservation.status = ReservationStatus.Confirmed;

      return { reservation: await manager.save(reservation), payment };
    });
  }

  private async scheduleExpiry(reservation: Reservation): Promise<void> {
    let timer: NodeJS.Timeout | undefined;

    // ioredis holds commands while Redis is down, so add() alone never settles.
    const timedOut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(`queue.add timed out after ${QUEUE_ADD_TIMEOUT_MS} ms`),
          ),
        QUEUE_ADD_TIMEOUT_MS,
      );
    });

    try {
      await Promise.race([
        this.expiryQueue.add(
          EXPIRE_RESERVATION,
          { reservationId: reservation.id },
          {
            jobId: `expire-${reservation.id}`,
            delay: Math.max(0, reservation.expiresAt.getTime() - Date.now()),
            priority: EXPIRY_PRIORITY,
          },
        ),
        timedOut,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async expireIfDue(id: string): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const { affected } = await manager
        .createQueryBuilder()
        .update(Reservation)
        .set({ status: ReservationStatus.Expired })
        .where('id = :id')
        .andWhere('status = :pending')
        .andWhere('expires_at <= now()')
        .setParameters({
          id,
          pending: ReservationStatus.Pending,
        })
        .execute();

      if (affected !== 1) {
        return false;
      }

      const reservation = await manager.findOneByOrFail(Reservation, {
        id,
      });

      await manager.increment(
        TicketType,
        { id: reservation.ticketTypeId },
        'quantityAvailable',
        reservation.quantity,
      );

      return true;
    });
  }

  async sweepExpired(limit = 100): Promise<number> {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError('limit must be a positive integer');
    }

    const due = await this.reservationsRepo.find({
      where: {
        status: ReservationStatus.Pending,
        expiresAt: LessThanOrEqual(new Date()),
      },
      select: { id: true },
      order: { expiresAt: 'ASC', id: 'ASC' },
      take: limit,
    });

    let expired = 0;

    for (const reservation of due) {
      try {
        if (await this.expireIfDue(reservation.id)) {
          expired += 1;
        }
      } catch (error: unknown) {
        // One bad row must not stop the batch; the next sweep retries it.
        this.logger.error(
          `Could not expire reservation ${reservation.id}`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }

    return expired;
  }
}
```

## 3. `backend/src/reservation/reservation-expiry.processor.ts`

```ts
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import {
  EXPIRE_RESERVATION,
  ExpireReservationJob,
  RESERVATION_QUEUE,
  SWEEP_EXPIRED,
} from './reservation-queue.js';
import { Logger, OnModuleDestroy } from '@nestjs/common';
import { ReservationService } from './reservation.service.js';
import { Job } from 'bullmq';

@Processor(RESERVATION_QUEUE, { concurrency: 5 })
export class ReservationExpiryProcessor
  extends WorkerHost
  implements OnModuleDestroy
{
  private readonly logger = new Logger(ReservationExpiryProcessor.name);

  constructor(private readonly reservationService: ReservationService) {
    super();
  }

  async process(job: Job<Partial<ExpireReservationJob>>): Promise<number> {
    if (job.name === SWEEP_EXPIRED) {
      return this.reservationService.sweepExpired();
    }

    if (job.name === EXPIRE_RESERVATION) {
      const { reservationId } = job.data;

      if (reservationId === undefined) {
        throw new Error(`${EXPIRE_RESERVATION} job carries no reservationId`);
      }

      return (await this.reservationService.expireIfDue(reservationId)) ? 1 : 0;
    }
    throw new Error(`Unknown job ${job.name}`);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    this.logger.error(
      `${job?.name ?? 'unknown'} ${String(job?.id)} failed on attempt ${String(job?.attemptsMade)}`,
      error.stack,
    );
  }

  async onModuleDestroy() {
    await this.worker.close();
  }
}
```

## 4. `backend/src/reservation/reservation-expiry.scheduler.ts`

```ts
import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import {
  RESERVATION_QUEUE,
  SWEEP_EXPIRED,
  SWEEP_PRIORITY,
} from './reservation-queue.js';

@Injectable()
export class ReservationExpiryScheduler implements OnModuleInit {
  constructor(
    @InjectQueue(RESERVATION_QUEUE)
    private readonly queue: Queue,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      SWEEP_EXPIRED,
      { pattern: '* * * * *' },
      {
        name: SWEEP_EXPIRED,
        data: {},
        opts: {
          priority: SWEEP_PRIORITY,
        },
      },
    );
  }
}
```

## 5. `backend/src/reservation/reservation.module.ts`

```ts
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { appConfig } from '../config/app.config.js';
import { Payment } from '../payment/payment.entity.js';
import { TicketType } from '../ticket-type/ticket-type.entity.js';
import { User } from '../users/user.entity.js';
import { Reservation } from './reservation.entity.js';
import { ReservationController } from './reservation.controller.js';
import { ReservationExpiryProcessor } from './reservation-expiry.processor.js';
import { ReservationExpiryScheduler } from './reservation-expiry.scheduler.js';
import { RESERVATION_QUEUE } from './reservation-queue.js';
import { ReservationService } from './reservation.service.js';

// No PaymentModule: nothing outside a confirmation writes the ledger, and a
// module with one entity and no routes would be a folder pretending to be a
// boundary.
@Module({
  imports: [
    TypeOrmModule.forFeature([Reservation, TicketType, Payment, User]),
    ConfigModule.forFeature(appConfig),
    AuthModule,

    // Five attempts with exponential backoff covers about 30 seconds of
    // transient failure: enough for a database restart, short of a real defect.
    BullModule.registerQueue({
      name: RESERVATION_QUEUE,
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: { age: 3600, count: 1000 },
        // Failures outlive successes: a failed job is the only one worth
        // reading afterwards.
        removeOnFail: { age: 86400 },
      },
    }),
  ],
  controllers: [ReservationController],
  providers: [
    ReservationService,
    ReservationExpiryProcessor,
    ReservationExpiryScheduler,
  ],
  exports: [ReservationService],
})
export class ReservationModule {}
```

## 6. `backend/test/create-test-app.ts`

```ts
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { ReservationExpiryScheduler } from '../src/reservation/reservation-expiry.scheduler.js';

export interface TestAppOptions {
  // Keep the real Redis-backed limiter. Only the rate-limit suite wants it.
  rateLimit?: boolean;
  sweep?: boolean;
}

// Never blocks, so a suite's own traffic cannot trip the limiter.
const unlimitedStorage: ThrottlerStorage = {
  increment: () =>
    Promise.resolve({
      totalHits: 1,
      timeToExpire: 60,
      isBlocked: false,
      timeToBlockExpire: 0,
    }),
};

/**
 * Boots the real application the way `main.ts` does, so end-to-end tests
 * exercise the actual global prefix, body limits, pipe and filter rather than a
 * differently-configured stand-in.
 *
 * Requires the development Postgres and Redis to be running:
 * `docker compose up -d` from the repository root. Phase 9 replaces that with
 * Testcontainers.
 */
export async function createTestApp(
  options: TestAppOptions = {},
): Promise<NestExpressApplication> {
  const builder = Test.createTestingModule({ imports: [AppModule] });

  if (options.sweep !== true) {
    builder.overrideProvider(ReservationExpiryScheduler).useValue({});
  }

  if (options.rateLimit !== true) {
    builder.overrideProvider(ThrottlerStorage).useValue(unlimitedStorage);
  }

  const moduleFixture = await builder.compile();

  const app = moduleFixture.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();

  return app;
}
```

## 7. `backend/test/reservation-expiry.e2e-spec.ts`

```ts
import { getQueueToken } from '@nestjs/bullmq';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { DataSource } from 'typeorm';
import {
  EXPIRE_RESERVATION,
  EXPIRY_PRIORITY,
  RESERVATION_QUEUE,
  SWEEP_EXPIRED,
  SWEEP_PRIORITY,
} from '../src/reservation/reservation-queue.js';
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

  // Runs the job POST /reservations queued now, instead of after the TTL.
  async function promoteExpiry(id: string): Promise<void> {
    const job = await queue.getJob(`expire-${id}`);

    if (job === undefined) {
      throw new Error(`No expiry job for ${id}`);
    }

    await job.promote();
  }

  async function jobStateOf(id: string): Promise<string> {
    return queue.getJobState(`expire-${id}`);
  }

  // Ceiling down to what is left, so returning any ticket trips the CHECK.
  async function poison(tierId: string): Promise<void> {
    await dataSource.query(
      'UPDATE ticket_types SET quantity_total = quantity_available WHERE id = $1',
      [tierId],
    );
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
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

  // Its own function so the shutdown test can boot a fresh app.
  async function boot(): Promise<void> {
    app = await createTestApp();
    dataSource = app.get(DataSource);
    reservations = app.get(ReservationService);
    queue = app.get<Queue>(getQueueToken(RESERVATION_QUEUE));
  }

  beforeAll(async () => {
    await boot();
    // sweep: false stops this app registering one; it cannot stop a dev boot's.
    await queue.removeJobScheduler(SWEEP_EXPIRED);
  });

  afterEach(() => {
    vi.restoreAllMocks();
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

    it('can be sold again once released', async () => {
      const small = await publishedTier(10);
      const id = await reserve(10, small);

      await request(app.getHttpServer())
        .post('/api/v1/reservations')
        .set('Authorization', `Bearer ${buyer.token}`)
        .send({ ticketTypeId: small, quantity: 1 })
        .expect(409);

      await backdate(id);
      expect(await reservations.expireIfDue(id)).toBe(true);

      await reserve(10, small);
      expect(await availableOf(small)).toBe(0);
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

    it('releases the rest of the batch when one row fails', async () => {
      const poisoned = await publishedTier(100);
      const bad = await reserve(5, poisoned);
      const good = await reserve(3);

      await backdate(good);
      // Older than `good`, so the sweep meets it first.
      await dataSource.query(
        "UPDATE reservations SET expires_at = now() - interval '2 minutes' WHERE id = $1",
        [bad],
      );
      await poison(poisoned);

      expect(await reservations.sweepExpired()).toBe(1);
      expect(await statusOf(good)).toBe('EXPIRED');
      expect(await statusOf(bad)).toBe('PENDING');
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

    it('still creates the reservation when the job cannot be queued', async () => {
      vi.spyOn(queue, 'add').mockRejectedValue(
        new Error('Connection is closed.'),
      );

      const id = await reserve(2);

      expect(await statusOf(id)).toBe('PENDING');
      expect(await queue.getJob(`expire-${id}`)).toBeUndefined();
    });

    // Measured with Redis down: queue.add was still pending after 10 s.
    it('does not wait on a queue.add that never settles', async () => {
      vi.spyOn(queue, 'add').mockReturnValue(
        new Promise<never>(() => undefined),
      );

      const started = Date.now();
      const id = await reserve(2);

      expect(Date.now() - started).toBeLessThan(3000);
      expect(await statusOf(id)).toBe('PENDING');
    });
  });

  // The processor holds this same ReservationService, so spies on it reach the worker.
  describe('failed jobs', () => {
    it('retries a transient failure and then succeeds', async () => {
      const id = await reserve(4);

      await backdate(id);

      const expire = vi
        .spyOn(reservations, 'expireIfDue')
        .mockRejectedValueOnce(new Error('Connection terminated unexpectedly'));

      await promoteExpiry(id);

      expect(
        await waitUntil(async () => (await jobStateOf(id)) === 'completed'),
      ).toBe(true);
      expect(expire).toHaveBeenCalledTimes(2);
      expect(await statusOf(id)).toBe('EXPIRED');
      expect(await availableOf(tier)).toBe(100);
    });

    // Real defaults, so about 15 s: 1 + 2 + 4 + 8 seconds between five attempts.
    it('backs off, gives up after five attempts, and leaves the rest to the sweep', async () => {
      const id = await reserve(4);

      await backdate(id);

      const calledAt: number[] = [];

      vi.spyOn(reservations, 'expireIfDue').mockImplementation(() => {
        calledAt.push(Date.now());

        return Promise.reject(new Error('Connection terminated unexpectedly'));
      });

      await promoteExpiry(id);

      expect(
        await waitUntil(async () => (await jobStateOf(id)) === 'failed', 25000),
      ).toBe(true);
      expect(calledAt).toHaveLength(5);

      const gaps = calledAt.slice(1).map((at, index) => at - calledAt[index]);

      expect(gaps[0]).toBeGreaterThanOrEqual(900);

      // Each gap roughly doubles; plain "longer" would pass a fixed backoff by luck.
      for (let index = 1; index < gaps.length; index += 1) {
        expect(gaps[index]).toBeGreaterThan(gaps[index - 1] * 1.5);
      }

      // The failed set is for reading; recovery never asks Redis.
      vi.restoreAllMocks();
      expect(await reservations.sweepExpired()).toBe(1);
      expect(await statusOf(id)).toBe('EXPIRED');
    }, 30000);

    it('completes rather than fails when there is nothing to expire', async () => {
      const id = await reserve(4);

      await promoteExpiry(id);

      expect(
        await waitUntil(async () => (await jobStateOf(id)) === 'completed'),
      ).toBe(true);
      expect((await queue.getJob(`expire-${id}`))?.returnvalue).toBe(0);
      expect(await statusOf(id)).toBe('PENDING');
    });
  });

  describe('scaling', () => {
    it('never runs more than five jobs at once', async () => {
      let inFlight = 0;
      let peak = 0;
      let finished = 0;

      vi.spyOn(reservations, 'expireIfDue').mockImplementation(async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await sleep(200);
        inFlight -= 1;
        finished += 1;

        return false;
      });

      await queue.addBulk(
        Array.from({ length: 12 }, () => ({
          name: EXPIRE_RESERVATION,
          data: { reservationId: UNKNOWN_ID },
        })),
      );

      expect(await waitUntil(() => Promise.resolve(finished === 12))).toBe(
        true,
      );
      // Five, not twelve: the limit is reached and held.
      expect(peak).toBe(5);
    });

    // addBulk lands all six in one MULTI, so the worker sees both kinds waiting.
    it('runs a single expiry before a waiting sweep', async () => {
      const order: string[] = [];

      vi.spyOn(reservations, 'sweepExpired').mockImplementation(() => {
        order.push('sweep');

        return Promise.resolve(0);
      });
      vi.spyOn(reservations, 'expireIfDue').mockImplementation(() => {
        order.push('expire');

        return Promise.resolve(false);
      });

      await queue.addBulk([
        ...Array.from({ length: 3 }, () => ({
          name: SWEEP_EXPIRED,
          data: {},
          opts: { priority: SWEEP_PRIORITY },
        })),
        ...Array.from({ length: 3 }, () => ({
          name: EXPIRE_RESERVATION,
          data: { reservationId: UNKNOWN_ID },
          opts: { priority: EXPIRY_PRIORITY },
        })),
      ]);

      expect(await waitUntil(() => Promise.resolve(order.length === 6))).toBe(
        true,
      );
      expect(order).toEqual([
        'expire',
        'expire',
        'expire',
        'sweep',
        'sweep',
        'sweep',
      ]);
    });

    // Closes the suite's app mid-job, then boots a fresh one to read the result.
    it('lets the job in flight finish when the app closes', async () => {
      const id = await reserve(4);

      await backdate(id);

      const expireIfDue = reservations.expireIfDue.bind(reservations);
      let started = false;

      vi.spyOn(reservations, 'expireIfDue').mockImplementation(
        async (reservationId) => {
          started = true;
          await sleep(500);

          return expireIfDue(reservationId);
        },
      );

      await promoteExpiry(id);
      expect(await waitUntil(() => Promise.resolve(started))).toBe(true);

      await app.close();
      await boot();

      expect(await statusOf(id)).toBe('EXPIRED');
      expect(await availableOf(tier)).toBe(100);
    }, 30000);

    // A failure after the status UPDATE must take the UPDATE with it.
    it('leaves no half-expired reservation when the release fails', async () => {
      const poisoned = await publishedTier(100);
      const id = await reserve(5, poisoned);

      await backdate(id);
      await poison(poisoned);

      const failure = await reservations.expireIfDue(id).then(
        () => undefined,
        (error: unknown) => error,
      );

      expect(errorCode(failure)).toBe('23514');
      expect(await statusOf(id)).toBe('PENDING');
      expect(await availableOf(poisoned)).toBe(95);
    });
  });
});
```

## Shënime

- **Email-et (slice 6): të lëna të hapura**, jo të refuzuara. Rikthehen kur të ketë ofrues falas, më herët në Fazën 12; reset-i i fjalëkalimit si veçori auth-i më vete.
- Mos e ekzekuto `start:dev` bashkë me `test:e2e`: worker-i i tij merr punët e testeve.
- Për Fazën 7: vrima mes commit-it dhe `queue.add` mbetet, e mbuluar nga skanimi, derisa ta mbyllë outbox-i.
- Gjatë një ndërprerjeje të Redis-it, çdo rezervim i ri lë një komandë në offline queue të ioredis derisa të mbarojnë riprovimet.
