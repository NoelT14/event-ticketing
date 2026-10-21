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
