import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import {
  type EventEnvelope,
  unsupportedVersion,
  validatePayload,
} from '../kafka/event-envelope.js';
import { KafkaEventConsumer } from '../kafka/kafka-event-consumer.js';
import { KafkaService } from '../kafka/kafka.service.js';
import { DomainEvent } from '../outbox/domain-events.js';
import { ReservationCreatedV1 } from '../outbox/event-schemas.js';
import {
  EXPIRE_RESERVATION,
  EXPIRY_PRIORITY,
  RESERVATION_QUEUE,
} from './reservation-queue.js';

const QUEUE_ADD_TIMEOUT_MS = 1000;

@Injectable()
export class ReservationExpiryConsumer extends KafkaEventConsumer {
  protected readonly groupName = 'reservation-expiry';

  constructor(
    kafka: KafkaService,
    @InjectQueue(RESERVATION_QUEUE)
    private readonly expiryQueue: Queue,
  ) {
    super(kafka);
  }

  // Idempotent without an inbox: the deterministic jobId refuses a second job for one reservation.
  async handle(envelope: EventEnvelope): Promise<void> {
    if (envelope.eventType !== DomainEvent.ReservationCreated) {
      return;
    }

    if (envelope.version !== 1) {
      throw unsupportedVersion(envelope);
    }

    const payload = validatePayload(envelope, ReservationCreatedV1);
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
