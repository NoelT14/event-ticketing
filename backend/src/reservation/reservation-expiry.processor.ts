import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import {
  EXPIRE_RESERVATION,
  ExpireReservationJob,
  RESERVATION_QUEUE,
  SWEEP_EXPIRED,
} from './reservation-queue.js';
import { Logger, OnModuleDestroy } from '@nestjs/common';
import { ReservationService } from './reservation.service.js';
import { Job } from 'bullmq';

@Processor(RESERVATION_QUEUE, { concurrency: 5 })
export class ReservationExpiryProcessor
  extends WorkerHost
  implements OnModuleDestroy
{
  private readonly logger = new Logger(ReservationExpiryProcessor.name);

  constructor(private readonly reservationService: ReservationService) {
    super();
  }

  async process(job: Job<Partial<ExpireReservationJob>>): Promise<number> {
    if (job.name === SWEEP_EXPIRED) {
      return this.reservationService.sweepExpired();
    }

    if (job.name === EXPIRE_RESERVATION) {
      const { reservationId } = job.data;

      if (reservationId === undefined) {
        throw new Error(`${EXPIRE_RESERVATION} job carries no reservationId`);
      }

      return (await this.reservationService.expireIfDue(reservationId)) ? 1 : 0;
    }
    throw new Error(`Unknown job ${job.name}`);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    this.logger.error(
      `${job?.name ?? 'unknown'} ${String(job?.id)} failed on attempt ${String(job?.attemptsMade)}`,
      error.stack,
    );
  }

  async onModuleDestroy() {
    await this.worker.close();
  }
}
