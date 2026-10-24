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
