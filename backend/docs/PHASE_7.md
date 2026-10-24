# Faza 7 — Ngjarjet dhe Transactional Outbox

Kodi i çdo fajli të fazës, siç është në burim (2026-10-21). Plani me arsyetimin: `git show 96da660:backend/docs/PHASE_7.md`.

## 1. `backend/package.json`, varësitë e shtuara

```json
"@nestjs/event-emitter": "^12.0.1",
```

## 2. `backend/db/migrations/20261021193656_create_outbox.cjs`

```js
// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.createTable('outbox', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));

    // No foreign key on purpose: the event outlives the row it describes.
    table.text('aggregate_type').notNullable();
    table.uuid('aggregate_id').notNullable();

    table.text('event_type').notNullable();
    table.jsonb('payload').notNullable();

    // Insertion order, not clock order: a clock stepping back cannot reorder events.
    table.specificType('position', 'bigint GENERATED ALWAYS AS IDENTITY');

    table.timestamp('published_at', { useTz: true }).nullable();
    table.integer('attempts').notNullable().defaultTo(0);
    table.text('last_error').nullable();
    table.timestamp('locked_until', { useTz: true }).nullable();

    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
    table
      .timestamp('updated_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());

    table.index(['aggregate_type', 'aggregate_id'], 'outbox_aggregate_index');
  });

  // Partial: the relay only reads unpublished rows, so this stays small while the table grows.
  await knex.raw(`
    CREATE INDEX outbox_unpublished_index
        ON outbox (position)
     WHERE published_at IS NULL
  `);

  await knex.raw(`
    ALTER TABLE outbox
      ADD CONSTRAINT outbox_attempts_non_negative
      CHECK (attempts >= 0)
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw(
    'ALTER TABLE outbox DROP CONSTRAINT outbox_attempts_non_negative',
  );

  await knex.schema.dropTable('outbox');
};
```

## 3. `backend/src/outbox/domain-events.ts`

```ts
export const DomainEvent = {
  ReservationCreated: 'reservation.created',
  ReservationExpired: 'reservation.expired',
  PaymentCompleted: 'payment.completed',
} as const;

// Ids and facts, never entities: a serialized entity ties the event to the schema.
export type ReservationCreatedPayload = {
  reservationId: string;
  ticketTypeId: string;
  userId: string;
  quantity: number;
  expiresAt: string;
};

export type ReservationExpiredPayload = {
  reservationId: string;
  ticketTypeId: string;
  quantity: number;
};

export type PaymentCompletedPayload = {
  paymentId: string;
  reservationId: string;
  userId: string;
  amountCredits: number;
};

export type DomainEventPayloads = {
  [DomainEvent.ReservationCreated]: ReservationCreatedPayload;
  [DomainEvent.ReservationExpired]: ReservationExpiredPayload;
  [DomainEvent.PaymentCompleted]: PaymentCompletedPayload;
};

export type DomainEventName = keyof DomainEventPayloads;

// One payment per reservation, so all three share its aggregate and its order.
export type AggregateType = 'reservation';
```

## 4. `backend/src/outbox/outbox-event.entity.ts`

```ts
import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('outbox')
export class OutboxEvent {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'text' })
  aggregateType: string;

  @Column({ type: 'uuid' })
  aggregateId: string;

  @Column({ type: 'text' })
  eventType: string;

  @Column({ type: 'jsonb' })
  payload: Record<string, unknown>;

  // Identity column: Postgres assigns it, and pg returns bigint as a string.
  @Column({ type: 'bigint', insert: false, update: false })
  position: string;

  @Column({ type: 'timestamptz', nullable: true })
  publishedAt: Date | null;

  @Column({ type: 'int', default: 0 })
  attempts: number;

  @Column({ type: 'text', nullable: true })
  lastError: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  lockedUntil: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
```

## 5. `backend/src/outbox/outbox.service.ts`

```ts
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager, Repository } from 'typeorm';
import type {
  AggregateType,
  DomainEventName,
  DomainEventPayloads,
} from './domain-events.js';
import { OutboxEvent } from './outbox-event.entity.js';

const PUBLISHED_RETENTION_DAYS = 7;

@Injectable()
export class OutboxService {
  constructor(
    @InjectRepository(OutboxEvent)
    private readonly outboxRepo: Repository<OutboxEvent>,
  ) { }


  async record<E extends DomainEventName>(
    manager: EntityManager,
    event: {
      aggregateType: AggregateType;
      aggregateId: string;
      eventType: E;
      payload: DomainEventPayloads[E];
    },
  ): Promise<void> {
    await manager.insert(OutboxEvent, {
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      eventType: event.eventType,
      payload: event.payload,
    });
  }

  async purgePublished(): Promise<number> {
    const { affected } = await this.outboxRepo
      .createQueryBuilder()
      .delete()
      .from(OutboxEvent)
      .where('published_at < now() - make_interval(days => :days)', {
        days: PUBLISHED_RETENTION_DAYS,
      })
      .execute();

    return affected ?? 0;
  }
}
```

## 6. `backend/src/outbox/outbox.relay.ts`

```ts
import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { OutboxEvent } from './outbox-event.entity.js';

const BATCH_SIZE = 50;
const LEASE_SECONDS = 30;
// Past this, a row stays in the table for diagnosis but leaves the hot path.
export const MAX_ATTEMPTS = 10;

@Injectable()
export class OutboxRelay {
  private readonly logger = new Logger(OutboxRelay.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(OutboxEvent)
    private readonly outboxRepo: Repository<OutboxEvent>,
    private readonly eventEmitter: EventEmitter2,
  ) { }

  async publishBatch(limit = BATCH_SIZE): Promise<number> {
    const claimed = await this.claim(limit);
    // A failed event holds back the later events of its aggregate, so order survives a retry.
    const blocked = new Set<string>();
    let published = 0;

    for (const row of claimed) {
      const aggregate = `${row.aggregateType}:${row.aggregateId}`;

      if (blocked.has(aggregate)) {
        await this.outboxRepo.update({ id: row.id }, { lockedUntil: null });
        continue;
      }

      try {
        await this.eventEmitter.emitAsync(row.eventType, row.payload);
        await this.outboxRepo.update(
          { id: row.id },
          { publishedAt: () => 'now()', lockedUntil: null },
        );
        published += 1;
      } catch (error: unknown) {
        blocked.add(aggregate);
        await this.outboxRepo.update(
          { id: row.id },
          {
            attempts: () => 'attempts + 1',
            lastError: error instanceof Error ? error.message : String(error),
            lockedUntil: null,
          },
        );
        this.logger.error(
          `Outbox ${row.id} (${row.eventType}) failed on attempt ${String(row.attempts + 1)}`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }

    return published;
  }

  // Short transaction: SKIP LOCKED splits rows between relays, the lease keeps them split after commit.
  private claim(limit: number): Promise<OutboxEvent[]> {
    return this.dataSource.transaction(async (manager) => {
      const rows = await manager
        .createQueryBuilder(OutboxEvent, 'outbox')
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .where('outbox.published_at IS NULL')
        .andWhere('outbox.attempts < :maxAttempts', {
          maxAttempts: MAX_ATTEMPTS,
        })
        .andWhere(
          '(outbox.locked_until IS NULL OR outbox.locked_until < now())',
        )
        .orderBy('outbox.position', 'ASC')
        .limit(limit)
        .getMany();

      if (rows.length > 0) {
        await manager
          .createQueryBuilder()
          .update(OutboxEvent)
          .set({ lockedUntil: () => 'now() + make_interval(secs => :lease)' })
          .setParameter('lease', LEASE_SECONDS)
          .whereInIds(rows.map((row) => row.id))
          .execute();
      }

      return rows;
    });
  }
}
```

## 7. `backend/src/outbox/outbox-queue.ts`

```ts
export const OUTBOX_QUEUE = 'outbox';
export const PUBLISH_OUTBOX = 'publish-outbox';
export const PURGE_OUTBOX = 'purge-published-outbox';
```

## 8. `backend/src/outbox/outbox.processor.ts`

```ts
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleDestroy } from '@nestjs/common';
import type { Job } from 'bullmq';
import { OUTBOX_QUEUE, PUBLISH_OUTBOX, PURGE_OUTBOX } from './outbox-queue.js';
import { OutboxRelay } from './outbox.relay.js';
import { OutboxService } from './outbox.service.js';

// Concurrency 1: one relay per process, so events leave in order.
@Processor(OUTBOX_QUEUE, { concurrency: 1 })
export class OutboxProcessor extends WorkerHost implements OnModuleDestroy {
  private readonly logger = new Logger(OutboxProcessor.name);

  constructor(
    private readonly relay: OutboxRelay,
    private readonly outboxService: OutboxService,
  ) {
    super();
  }

  async process(job: Job): Promise<number> {
    if (job.name === PUBLISH_OUTBOX) {
      return this.relay.publishBatch();
    }

    if (job.name === PURGE_OUTBOX) {
      const deleted = await this.outboxService.purgePublished();

      this.logger.log(`Purged ${String(deleted)} published outbox rows`);

      return deleted;
    }

    throw new Error(`Unknown job ${job.name}`);
  }

  // Let an in-flight batch finish instead of dying mid-publish.
  async onModuleDestroy(): Promise<void> {
    await this.worker.close();
  }
}
```

## 9. `backend/src/outbox/outbox.scheduler.ts`

```ts
import { InjectQueue } from '@nestjs/bullmq';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import { OUTBOX_QUEUE, PUBLISH_OUTBOX, PURGE_OUTBOX } from './outbox-queue.js';

@Injectable()
export class OutboxScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(OutboxScheduler.name);

  constructor(@InjectQueue(OUTBOX_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      // One second is the event latency. LISTEN/NOTIFY only once that is measured as a problem.
      await this.queue.upsertJobScheduler(
        PUBLISH_OUTBOX,
        { every: 1000 },
        { name: PUBLISH_OUTBOX, data: {} },
      );
      await this.queue.upsertJobScheduler(
        PURGE_OUTBOX,
        { pattern: '0 * * * *' },
        { name: PURGE_OUTBOX, data: {} },
      );
    } catch (error) {
      // Redis down must not stop the application from booting.
      this.logger.error(
        'Could not schedule outbox jobs',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
```

## 10. `backend/src/outbox/outbox.module.ts`

```ts
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OutboxEvent } from './outbox-event.entity.js';
import { OUTBOX_QUEUE } from './outbox-queue.js';
import { OutboxProcessor } from './outbox.processor.js';
import { OutboxRelay } from './outbox.relay.js';
import { OutboxScheduler } from './outbox.scheduler.js';
import { OutboxService } from './outbox.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([OutboxEvent]),
    BullModule.registerQueue({
      name: OUTBOX_QUEUE,
      defaultJobOptions: {
        // The next tick is the retry; a job every second must not pile up history.
        attempts: 1,
        removeOnComplete: { age: 60, count: 100 },
        removeOnFail: { age: 86400, count: 1000 },
      },
    }),
  ],
  providers: [OutboxService, OutboxRelay, OutboxProcessor, OutboxScheduler],
  exports: [OutboxService],
})
export class OutboxModule {}
```

## 11. `backend/src/reservation/reservation-expiry.listener.ts`

```ts
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { Queue } from 'bullmq';
import {
  DomainEvent,
  type ReservationCreatedPayload,
} from '../outbox/domain-events.js';
import {
  EXPIRE_RESERVATION,
  EXPIRY_PRIORITY,
  RESERVATION_QUEUE,
} from './reservation-queue.js';

const QUEUE_ADD_TIMEOUT_MS = 1000;

@Injectable()
export class ReservationExpiryListener {
  constructor(
    @InjectQueue(RESERVATION_QUEUE)
    private readonly expiryQueue: Queue,
  ) {}

  // suppressErrors defaults to true, which would mark a failed event as published.
  @OnEvent(DomainEvent.ReservationCreated, { suppressErrors: false })
  async scheduleExpiry(payload: ReservationCreatedPayload): Promise<void> {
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
          { reservationId: payload.reservationId },
          {
            jobId: `expire-${payload.reservationId}`,
            delay: Math.max(0, Date.parse(payload.expiresAt) - Date.now()),
            priority: EXPIRY_PRIORITY,
          },
        ),
        timedOut,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
```

## 12. `backend/src/reservation/reservation.service.ts`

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
import { DomainEvent } from '../outbox/domain-events.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { Payment } from '../payment/payment.entity.js';
import { TicketType } from '../ticket-type/ticket-type.entity.js';
import { User } from '../users/user.entity.js';
import type { CreateReservationDto } from './dto/reservation.dto.js';
import { Reservation } from './reservation.entity.js';
import { ReservationStatus } from './reservation-status.js';

const RESERVATION_NOT_FOUND = 'Reservation not found';
const TICKET_TYPE_NOT_FOUND = 'Ticket type not found';

@Injectable()
export class ReservationService {
  private readonly logger = new Logger(ReservationService.name);

  constructor(
    @InjectRepository(Reservation)
    private readonly reservationsRepo: Repository<Reservation>,
    private readonly dataSource: DataSource,
    @Inject(appConfig.KEY)
    private readonly appConfiguration: ConfigType<typeof appConfig>,
    private readonly outbox: OutboxService,
  ) {}

  async createForCaller(
    userId: string,
    dto: CreateReservationDto,
  ): Promise<Reservation> {
    return this.dataSource.transaction(async (manager) => {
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

      const reservation = await manager.save(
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

      // Same transaction: one commit decides the reservation and its event.
      await this.outbox.record(manager, {
        aggregateType: 'reservation',
        aggregateId: reservation.id,
        eventType: DomainEvent.ReservationCreated,
        payload: {
          reservationId: reservation.id,
          ticketTypeId: reservation.ticketTypeId,
          userId: reservation.userId,
          quantity: reservation.quantity,
          expiresAt: reservation.expiresAt.toISOString(),
        },
      });

      return reservation;
    });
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

      const confirmed = await manager.save(reservation);

      await this.outbox.record(manager, {
        aggregateType: 'reservation',
        aggregateId: reservation.id,
        eventType: DomainEvent.PaymentCompleted,
        payload: {
          paymentId: payment.id,
          reservationId: reservation.id,
          userId,
          amountCredits,
        },
      });

      return { reservation: confirmed, payment };
    });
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

      await this.outbox.record(manager, {
        aggregateType: 'reservation',
        aggregateId: reservation.id,
        eventType: DomainEvent.ReservationExpired,
        payload: {
          reservationId: reservation.id,
          ticketTypeId: reservation.ticketTypeId,
          quantity: reservation.quantity,
        },
      });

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

## 13. `backend/src/reservation/reservation.module.ts`

```ts
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { appConfig } from '../config/app.config.js';
import { OutboxModule } from '../outbox/outbox.module.js';
import { Payment } from '../payment/payment.entity.js';
import { TicketType } from '../ticket-type/ticket-type.entity.js';
import { User } from '../users/user.entity.js';
import { Reservation } from './reservation.entity.js';
import { ReservationController } from './reservation.controller.js';
import { ReservationExpiryListener } from './reservation-expiry.listener.js';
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
    OutboxModule,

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
    ReservationExpiryListener,
  ],
  exports: [ReservationService],
})
export class ReservationModule {}
```

## 14. `backend/src/app.module.ts`

```ts
import { Module, ValidationPipe } from '@nestjs/common';
import { ConfigModule, ConfigType } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_PIPE, Reflector } from '@nestjs/core';
import { AuthModule } from './auth/auth.module.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { validationExceptionFactory } from './common/validation/validation-exception-factory.js';
import { appConfig } from './config/app.config.js';
import { databaseConfig } from './config/database.config.js';
import { validateEnv } from './config/env.validation.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { authConfig } from './config/auth.config.js';
import { OrganizationModule } from './organization/organization.module.js';
import { EventModule } from './event/event.module.js';
import { TicketTypeModule } from './ticket-type/ticket-type.module.js';
import { CreditsModule } from './credits/credits.module.js';
import { ReservationModule } from './reservation/reservation.module.js';
import { RedisModule } from './redis/redis.module.js';
import { CacheModule } from './cache/cache.module.js';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { redisConfig } from './config/redis.config.js';
import { RateLimitModule } from './rate-limit/rate-limit.module.js';
import { STRICT_RATE_LIMIT } from './rate-limit/strict-rate-limit.decorator.js';
import { RedisThrottlerStorage } from './rate-limit/redis-throttler.storage.js';
import { QueueModule } from './queue/queue.module.js';
import { EventEmitterModule } from '@nestjs/event-emitter';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      // One .env at the repository root is the single source of truth for both
      // Docker Compose and this application, so the database credentials cannot
      // drift apart. Resolved against the working directory, which is
      // `backend/` for every npm script here. From Phase 10 the container gets
      // its variables injected and reads no file at all.
      envFilePath: '../.env',

      load: [appConfig, databaseConfig, authConfig, redisConfig],
      validate: validateEnv,
    }),
    RedisModule,
    CacheModule,
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule.forFeature(redisConfig), RateLimitModule],
      inject: [redisConfig.KEY, RedisThrottlerStorage, Reflector],
      useFactory: (
        config: ConfigType<typeof redisConfig>,
        storage: RedisThrottlerStorage,
        reflector: Reflector,
      ) => ({
        storage,
        throttlers: [
          {
            name: 'default',
            ttl: config.rateLimitWindowSeconds * 1000,
            limit: config.rateLimitMax,
          },
          {
            name: 'auth',
            ttl: config.rateLimitWindowSeconds * 1000,
            limit: config.rateLimitAuthMax,
            skipIf: (context) =>
              reflector.get<boolean>(
                STRICT_RATE_LIMIT,
                context.getHandler(),
              ) !== true,
          },
        ],
      }),
    }),
    QueueModule,
    EventEmitterModule.forRoot(),
    DatabaseModule,
    HealthModule,
    // UsersModule arrives through AuthModule
    AuthModule,
    OrganizationModule,
    EventModule,
    TicketTypeModule,
    CreditsModule,
    ReservationModule,
  ],
  providers: [
    {
      // Registered through the DI container rather than
      // `app.useGlobalPipes()`, so global behaviour is declared in one place
      // and can take injected dependencies later without being rewritten.
      provide: APP_PIPE,
      useValue: new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: false },
        exceptionFactory: validationExceptionFactory,
      }),
    },
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule { }
```

## 15. `backend/test/create-test-app.ts`

```ts
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { OutboxScheduler } from '../src/outbox/outbox.scheduler.js';
import { ReservationExpiryScheduler } from '../src/reservation/reservation-expiry.scheduler.js';

export interface TestAppOptions {
  // Keep the real Redis-backed limiter. Only the rate-limit suite wants it.
  rateLimit?: boolean;
  sweep?: boolean;
  // Off by default: suites call OutboxRelay.publishBatch() themselves.
  relay?: boolean;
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

  if (options.relay !== true) {
    builder.overrideProvider(OutboxScheduler).useValue({});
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

## 16. `backend/test/outbox.e2e-spec.ts`

```ts
import { getQueueToken } from '@nestjs/bullmq';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { DataSource } from 'typeorm';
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

// Truncates outbox, payments, reservations, ticket_types, events, users, organizations.
describe('Outbox (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let reservations: ReservationService;
  let relay: OutboxRelay;
  let emitter: EventEmitter2;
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

  // Records what the relay emits, in order, and still emits it.
  function recordEmissions(): string[] {
    const emitted: string[] = [];
    const emitAsync = emitter.emitAsync.bind(emitter);

    vi.spyOn(emitter, 'emitAsync').mockImplementation((event, ...values) => {
      emitted.push(`${String(event)} ${String(values[0].reservationId)}`);

      return emitAsync(event, ...values);
    });

    return emitted;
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
    emitter = app.get(EventEmitter2);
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
      'TRUNCATE TABLE outbox, payments, reservations, ticket_types, events, users, organizations CASCADE',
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
        'SELECT aggregate_type, aggregate_id, event_type, payload, published_at, attempts FROM outbox',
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
        'SELECT payload FROM outbox WHERE event_type = $1',
        [DomainEvent.PaymentCompleted],
      );

      expect(rows).toEqual([
        {
          payload: {
            paymentId: payments[0]?.id,
            reservationId: id,
            userId: buyer.id,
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

      const emitted = recordEmissions();

      expect(await relay.publishBatch()).toBe(3);
      expect(emitted).toEqual([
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

      const emitted = recordEmissions();

      expect(await relay.publishBatch()).toBe(2);
      expect(emitted).toEqual([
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

      const emitAsync = emitter.emitAsync.bind(emitter);

      vi.spyOn(emitter, 'emitAsync').mockImplementation((event, ...values) =>
        event === DomainEvent.ReservationCreated &&
        values[0].reservationId === failing
          ? Promise.reject(new Error('listener down'))
          : emitAsync(event, ...values),
      );

      expect(await relay.publishBatch()).toBe(1);
      expect(await outboxState()).toEqual([
        {
          event_type: DomainEvent.ReservationCreated,
          aggregate_id: failing,
          attempts: 1,
          last_error: 'listener down',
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

      const emitted = recordEmissions();

      expect(await relay.publishBatch()).toBe(2);
      expect(emitted).toEqual([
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
      vi.spyOn(emitter, 'emitAsync').mockImplementation(
        async (_event, payload: { n: number }) => {
          seen.push(payload.n);
          second ??= relay.publishBatch(20);
          await sleep(10);

          return [];
        },
      );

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

      expect(await relay.publishBatch()).toBe(0);
      expect(await expiryQueue.getJob(`expire-${id}`)).toBeUndefined();

      await dataSource.query(
        "UPDATE outbox SET locked_until = now() - interval '1 second'",
      );

      expect(await relay.publishBatch()).toBe(1);
      expect(await expiryQueue.getJobState(`expire-${id}`)).toBe('delayed');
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

  describe('idempotent consumers', () => {
    it('the same event published twice schedules one expiry job', async () => {
      const id = await reserve(2);

      expect(await relay.publishBatch()).toBe(1);

      // What a relay leaves behind if it publishes and dies before marking.
      await dataSource.query('UPDATE outbox SET published_at = NULL');

      expect(await relay.publishBatch()).toBe(1);

      // Counted by reservation, not by job id: the effect, not the mechanism.
      const delayed = await expiryQueue.getDelayed();
      const forThisReservation = delayed.filter(
        (job) => job.data.reservationId === id,
      );

      expect(forThisReservation).toHaveLength(1);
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
```

## 17. `backend/test/reservation-expiry.e2e-spec.ts`

```ts
import { getQueueToken } from '@nestjs/bullmq';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { OUTBOX_QUEUE, PUBLISH_OUTBOX } from '../src/outbox/outbox-queue.js';
import { OutboxRelay } from '../src/outbox/outbox.relay.js';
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

// Truncates outbox, payments, reservations, ticket_types, events, users, organizations.
describe('Reservation expiry (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let reservations: ReservationService;
  let queue: Queue;
  let relay: OutboxRelay;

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

  // Publishes ReservationCreated, then runs the job its listener queued, instead of after the TTL.
  async function promoteExpiry(id: string): Promise<void> {
    await relay.publishBatch();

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

  async function outboxOf(
    id: string,
  ): Promise<
    { attempts: number; last_error: string | null; published_at: Date | null }[]
  > {
    return dataSource.query(
      'SELECT attempts, last_error, published_at FROM outbox WHERE aggregate_id = $1',
      [id],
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
    relay = app.get(OutboxRelay);
  }

  beforeAll(async () => {
    await boot();
    // sweep: false and relay: false stop this app registering them; they cannot stop a dev boot's.
    await queue.removeJobScheduler(SWEEP_EXPIRED);
    await app
      .get<Queue>(getQueueToken(OUTBOX_QUEUE))
      .removeJobScheduler(PUBLISH_OUTBOX);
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
      'TRUNCATE TABLE outbox, payments, reservations, ticket_types, events, users, organizations CASCADE',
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
    // The Phase 6 gap, closed: the request writes the event, never Redis.
    it('is scheduled by the relay, not by POST /reservations', async () => {
      const id = await reserve(2);

      expect(await queue.getJob(`expire-${id}`)).toBeUndefined();

      expect(await relay.publishBatch()).toBe(1);
      expect(await queue.getJobState(`expire-${id}`)).toBe('delayed');
    });

    // End to end: the relay publishes, the listener queues, the worker expires.
    it('expires the reservation once the worker runs it', async () => {
      const id = await reserve(3);

      await backdate(id);
      await promoteExpiry(id);

      const expired = await waitUntil(
        async () => (await statusOf(id)) === 'EXPIRED',
      );

      expect(expired).toBe(true);
      expect(await availableOf(tier)).toBe(100);
    });

    // A republished event must not be able to queue a second expiry for one row.
    it('refuses a second job under the same deterministic id', async () => {
      const id = await reserve(1);

      await relay.publishBatch();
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

    // Also proves suppressErrors: false, or the failure would be marked published.
    it('keeps the event in the outbox when the job cannot be queued', async () => {
      const id = await reserve(2);

      vi.spyOn(queue, 'add').mockRejectedValue(
        new Error('Connection is closed.'),
      );

      expect(await relay.publishBatch()).toBe(0);
      expect(await outboxOf(id)).toEqual([
        {
          attempts: 1,
          last_error: 'Connection is closed.',
          published_at: null,
        },
      ]);

      vi.restoreAllMocks();

      expect(await relay.publishBatch()).toBe(1);
      expect(await queue.getJobState(`expire-${id}`)).toBe('delayed');
    });

    // Measured with Redis down: queue.add was still pending after 10 s.
    it('does not let a queue.add that never settles hold the relay', async () => {
      const id = await reserve(2);

      vi.spyOn(queue, 'add').mockReturnValue(
        new Promise<never>(() => undefined),
      );

      const started = Date.now();

      expect(await relay.publishBatch()).toBe(0);
      expect(Date.now() - started).toBeLessThan(3000);

      const [row] = await outboxOf(id);

      expect(row?.attempts).toBe(1);
      expect(row?.last_error).toContain('timed out');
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

- **Ndryshe nga plani:** relay-i merr tufën me një transaksion të shkurtër (`FOR UPDATE SKIP LOCKED` + lease 30 s te `locked_until`) dhe publikon jashtë transaksionit, sepse dëgjuesi i skadimit thërret Redis-in dhe rregulli ndalon thirrje të jashtme brenda një transaksioni. Vendim i pronarit, 2026-10-21.
- **Ndryshe nga plani: rendi sipas `position`** (`bigint GENERATED ALWAYS AS IDENTITY`), jo sipas kohës. Ora e VM-it të Docker-it u kthye mbrapa mes dy insert-eve dhe e vendosi një `ReservationExpired` para `ReservationCreated` të vet; dy teste dështuan rrallë. Testi `orders by insertion, not by the clock` e ruan këtë. Vendim i pronarit, 2026-10-24.
- **Ndryshe nga plani:** `created_at` në vend të `occurred_at` (do të mbanin të njëjtën vlerë); ngjarjet te `src/outbox/domain-events.ts`, sepse `src/event/` është moduli i eventeve; të treja ngjarjet mbi agregatin `reservation`; `processed_events` (slice 5, mënyra c) nuk u ndërtua, sepse asnjë dëgjues nuk e kërkon.
- `@OnEvent` ka `suppressErrors: true` si parazgjedhje: një dëgjues që dështon do të shënohej i publikuar. Çdo dëgjues i relay-t kërkon `suppressErrors: false`.
- `outbox` u shtua te `TRUNCATE` në `cache`, `concurrency-baseline`, `concurrency-strategies`, `confirmation`, `deadlock` dhe `reservations` e2e.
- Relay-i është i fikur në teste (`relay: false`); suitat thërrasin `publishBatch()`. Mos e ekzekuto `start:dev` bashkë me `test:e2e`.
- Për Fazën 8: publikimi brenda procesit bëhet Kafka; `aggregate_id` bëhet çelësi i partitionit; konsumatorët dalin nga procesi.
- Ende e hapur: `LISTEN/NOTIFY` vetëm kur latenca e 1 s të matet si problem; alarm mbi rreshtat me `attempts >= 10` në Fazën 12; asnjë ngjarje për anulimin (spec-u rendit tri); 50 rreshta × 1 s timeout mund ta kalojnë lease-in 30 s, dhe atëherë një relay tjetër mund të ripublikojë, që at-least-once e lejon.
