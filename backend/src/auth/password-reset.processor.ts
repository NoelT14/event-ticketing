import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleDestroy } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  PASSWORD_RESET_QUEUE,
  type PasswordResetJob,
  SEND_RESET_LINK,
} from './password-reset.constants.js';
import { PasswordResetService } from './password-reset.service.js';

@Processor(PASSWORD_RESET_QUEUE, { concurrency: 2 })
export class PasswordResetProcessor
  extends WorkerHost
  implements OnModuleDestroy
{
  private readonly logger = new Logger(PasswordResetProcessor.name);

  constructor(private readonly passwordReset: PasswordResetService) {
    super();
  }

  async process(job: Job<PasswordResetJob>): Promise<{ sent: boolean }> {
    if (job.name !== SEND_RESET_LINK) {
      throw new Error(`Unknown job ${job.name}`);
    }

    return { sent: await this.passwordReset.sendLink(job.data.email) };
  }

  // The job id, not the address: an email address does not belong in a log.
  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    this.logger.error(
      `${job?.name ?? 'unknown'} ${String(job?.id)} failed on attempt ${String(job?.attemptsMade)}`,
      error.stack,
    );
  }

  // Let a send in flight finish instead of being cut off mid-transaction.
  async onModuleDestroy(): Promise<void> {
    await this.worker.close();
  }
}
