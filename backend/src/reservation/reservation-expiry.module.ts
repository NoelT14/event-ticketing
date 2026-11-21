import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { KafkaModule } from '../kafka/kafka.module.js';
import { ReservationExpiryConsumer } from './reservation-expiry.consumer.js';
import { ReservationExpiryProcessor } from './reservation-expiry.processor.js';
import { ReservationExpiryScheduler } from './reservation-expiry.scheduler.js';
import { RESERVATION_QUEUE } from './reservation-queue.js';
import { ReservationModule } from './reservation.module.js';

@Module({
  imports: [
    ReservationModule,
    KafkaModule,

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
  providers: [
    ReservationExpiryProcessor,
    ReservationExpiryScheduler,
    ReservationExpiryConsumer,
  ],
})
export class ReservationExpiryModule { }
