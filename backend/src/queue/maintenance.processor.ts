import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleDestroy } from '@nestjs/common';
import type { Job } from 'bullmq';
import { RefreshTokenService } from '../auth/refresh-token.service.js';
import { MAINTENANCE_QUEUE, PURGE_EXPIRED_TOKENS } from './queue.constants.js';

// Low concurrency: each job holds a pooled connection shared with HTTP traffic.
@Processor(MAINTENANCE_QUEUE, { concurrency: 2 })
export class MaintenanceProcessor extends WorkerHost implements OnModuleDestroy {
  private readonly logger = new Logger(MaintenanceProcessor.name);

  constructor(private readonly refreshTokenService: RefreshTokenService) {
    super();
  }

  async process(job: Job): Promise<{ deleted: number }> {
    if (job.name !== PURGE_EXPIRED_TOKENS) {
      throw new Error(`Unknown job ${job.name}`);
    }

    const deleted = await this.refreshTokenService.purgeExpired();

    this.logger.log(`Purged ${String(deleted)} expired refresh tokens`);

    return { deleted };
  }

  // Let an in-flight job finish instead of being killed mid-transaction.
  async onModuleDestroy(): Promise<void> {
    await this.worker.close();
  }
}
