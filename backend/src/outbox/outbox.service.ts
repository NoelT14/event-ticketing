import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager, Repository } from 'typeorm';
import {
  type AggregateType,
  type DomainEventName,
  type DomainEventPayloads,
  DomainEventVersion,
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
      version: DomainEventVersion[event.eventType],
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
