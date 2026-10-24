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
