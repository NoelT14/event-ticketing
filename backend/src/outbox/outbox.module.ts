import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { KafkaModule } from '../kafka/kafka.module.js';
import { OutboxEvent } from './outbox-event.entity.js';
import { OUTBOX_QUEUE } from './outbox-queue.js';
import { OutboxProcessor } from './outbox.processor.js';
import { OutboxRelay } from './outbox.relay.js';
import { OutboxScheduler } from './outbox.scheduler.js';
import { OutboxService } from './outbox.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([OutboxEvent]),
    KafkaModule,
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
