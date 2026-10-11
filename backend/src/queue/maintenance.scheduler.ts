import { InjectQueue } from '@nestjs/bullmq';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { MAINTENANCE_QUEUE, PURGE_EXPIRED_TOKENS } from './queue.constants.js';

@Injectable()
export class MaintenanceScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(MaintenanceScheduler.name);

  constructor(@InjectQueue(MAINTENANCE_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      // Fixed id: a restart re-points the same schedule instead of adding one.
      await this.queue.upsertJobScheduler(
        'purge-expired-tokens',
        { pattern: '0 * * * *' },
        { name: PURGE_EXPIRED_TOKENS, data: {} },
      );
    } catch (error) {
      // Redis down must not stop the application from booting.
      this.logger.error(
        'Could not schedule maintenance jobs',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
