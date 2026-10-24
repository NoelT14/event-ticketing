import { InjectQueue } from '@nestjs/bullmq';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import { OUTBOX_QUEUE, PUBLISH_OUTBOX, PURGE_OUTBOX } from './outbox-queue.js';

@Injectable()
export class OutboxScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(OutboxScheduler.name);

  constructor(@InjectQueue(OUTBOX_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      // One second is the event latency. LISTEN/NOTIFY only once that is measured as a problem.
      await this.queue.upsertJobScheduler(
        PUBLISH_OUTBOX,
        { every: 1000 },
        { name: PUBLISH_OUTBOX, data: {} },
      );
      await this.queue.upsertJobScheduler(
        PURGE_OUTBOX,
        { pattern: '0 * * * *' },
        { name: PURGE_OUTBOX, data: {} },
      );
    } catch (error) {
      // Redis down must not stop the application from booting.
      this.logger.error(
        'Could not schedule outbox jobs',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
