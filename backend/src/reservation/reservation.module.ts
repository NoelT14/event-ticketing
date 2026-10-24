import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { appConfig } from '../config/app.config.js';
import { KafkaModule } from '../kafka/kafka.module.js';
import { OutboxModule } from '../outbox/outbox.module.js';
import { Payment } from '../payment/payment.entity.js';
import { TicketType } from '../ticket-type/ticket-type.entity.js';
import { User } from '../users/user.entity.js';
import { Reservation } from './reservation.entity.js';
import { ReservationController } from './reservation.controller.js';
import { ReservationExpiryConsumer } from './reservation-expiry.consumer.js';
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
  controllers: [ReservationController],
  providers: [
    ReservationService,
    ReservationExpiryProcessor,
    ReservationExpiryScheduler,
    ReservationExpiryConsumer,
  ],
  exports: [ReservationService],
})
export class ReservationModule {}
