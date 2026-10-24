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
