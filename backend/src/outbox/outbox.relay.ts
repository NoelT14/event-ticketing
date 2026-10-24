import confluent, { type KafkaJS } from '@confluentinc/kafka-javascript';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import type { EventEnvelope } from '../kafka/event-envelope.js';
import { KafkaService } from '../kafka/kafka.service.js';
import { OutboxEvent } from './outbox-event.entity.js';

const BATCH_SIZE = 50;
const LEASE_SECONDS = 30;
// Past this, a row stays in the table for diagnosis but leaves the hot path.
export const MAX_ATTEMPTS = 10;

const { ErrorCodes, KafkaJSError } = confluent.KafkaJS;

// Kafka refused this message itself; anything else is the broker, and counts against no row.
const MESSAGE_ERRORS = new Set<number>([
  ErrorCodes.ERR_MSG_SIZE_TOO_LARGE,
  ErrorCodes.ERR_RECORD_LIST_TOO_LARGE,
  ErrorCodes.ERR_INVALID_MSG,
  ErrorCodes.ERR_INVALID_RECORD,
]);

function isMessageError(error: unknown): boolean {
  return error instanceof KafkaJSError && MESSAGE_ERRORS.has(error.code);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toMessage(row: OutboxEvent): KafkaJS.Message {
  const envelope: EventEnvelope = {
    eventId: row.id,
    eventType: row.eventType,
    version: row.version,
    occurredAt: row.createdAt.toISOString(),
    aggregateId: row.aggregateId,
    payload: row.payload,
  };

  return {
    key: row.aggregateId,
    value: JSON.stringify(envelope),
    headers: {
      'event-type': row.eventType,
      'event-version': String(row.version),
    },
  };
}

@Injectable()
export class OutboxRelay {
  private readonly logger = new Logger(OutboxRelay.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(OutboxEvent)
    private readonly outboxRepo: Repository<OutboxEvent>,
    private readonly kafka: KafkaService,
  ) { }

  async publishBatch(limit = BATCH_SIZE): Promise<number> {
    const claimed = await this.claim(limit);
    // A failed event holds back the later events of its aggregate, so order survives a retry.
    const blocked = new Set<string>();
    let published = 0;

    for (const [index, row] of claimed.entries()) {
      const aggregate = `${row.aggregateType}:${row.aggregateId}`;

      if (blocked.has(aggregate)) {
        await this.release([row]);
        continue;
      }

      try {
        await this.kafka.publish(this.kafka.eventsTopic, toMessage(row));
        await this.outboxRepo.update(
          { id: row.id },
          { publishedAt: () => 'now()', lockedUntil: null },
        );
        published += 1;
      } catch (error: unknown) {
        if (!isMessageError(error)) {
          // A broker outage would otherwise spend every row's attempts and quarantine good events.
          await this.release(claimed.slice(index));
          this.logger.warn(
            `Kafka unavailable, ${String(claimed.length - index)} events wait for the next pass: ${describe(error)}`,
          );
          return published;
        }

        blocked.add(aggregate);
        await this.outboxRepo.update(
          { id: row.id },
          {
            attempts: () => 'attempts + 1',
            lastError: describe(error),
            lockedUntil: null,
          },
        );
        this.logger.error(
          `Outbox ${row.id} (${row.eventType}) refused on attempt ${String(row.attempts + 1)}`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }

    return published;
  }

  private async release(rows: OutboxEvent[]): Promise<void> {
    await this.outboxRepo.update(
      { id: In(rows.map((row) => row.id)) },
      { lockedUntil: null },
    );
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
