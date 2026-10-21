import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, LessThanOrEqual } from 'typeorm';
import { appConfig } from '../config/app.config.js';
import { EventStatus } from '../event/events-status.js';
import { Payment } from '../payment/payment.entity.js';
import { TicketType } from '../ticket-type/ticket-type.entity.js';
import { User } from '../users/user.entity.js';
import type { CreateReservationDto } from './dto/reservation.dto.js';
import { Reservation } from './reservation.entity.js';
import { ReservationStatus } from './reservation-status.js';
import {
  EXPIRE_RESERVATION,
  EXPIRY_PRIORITY,
  RESERVATION_QUEUE,
} from './reservation-queue.js';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';

const RESERVATION_NOT_FOUND = 'Reservation not found';
const TICKET_TYPE_NOT_FOUND = 'Ticket type not found';
const QUEUE_ADD_TIMEOUT_MS = 1000;

@Injectable()
export class ReservationService {
  private readonly logger = new Logger(ReservationService.name);

  constructor(
    @InjectRepository(Reservation)
    private readonly reservationsRepo: Repository<Reservation>,
    private readonly dataSource: DataSource,
    @Inject(appConfig.KEY)
    private readonly appConfiguration: ConfigType<typeof appConfig>,
    @InjectQueue(RESERVATION_QUEUE)
    private readonly expiryQueue: Queue,
  ) {}

  async createForCaller(
    userId: string,
    dto: CreateReservationDto,
  ): Promise<Reservation> {
    const reservation = await this.dataSource.transaction(async (manager) => {
      const ticketType = await manager.findOne(TicketType, {
        where: {
          id: dto.ticketTypeId,
          event: { status: EventStatus.Published },
        },
      });

      if (ticketType === null) {
        throw new NotFoundException(TICKET_TYPE_NOT_FOUND);
      }

      // The guard lives in the WHERE, so Postgres decides under the row lock.
      // affected === 0 is the sold-out answer, not an error.
      const { affected } = await manager
        .createQueryBuilder()
        .update(TicketType)
        .set({ quantityAvailable: () => 'quantity_available - :quantity' })
        .where('id = :id')
        .andWhere('quantity_available >= :quantity')
        .setParameters({ id: ticketType.id, quantity: dto.quantity })
        .execute();

      if (affected === 0) {
        throw new ConflictException('Not enough tickets left');
      }

      return manager.save(
        manager.create(Reservation, {
          userId,
          ticketTypeId: ticketType.id,
          quantity: dto.quantity,
          status: ReservationStatus.Pending,
          expiresAt: new Date(
            Date.now() +
              this.appConfiguration.reservationTtlMinutes * 60 * 1000,
          ),
        }),
      );
    });

    try {
      await this.scheduleExpiry(reservation);
    } catch (error: unknown) {
      // Already committed: a 500 here invites a retry that holds a second batch.
      this.logger.error(
        `Expiry job not queued for reservation ${reservation.id}; the sweep will release it`,
        error instanceof Error ? error.stack : String(error),
      );
    }

    return reservation;
  }

  async listForCaller(
    userId: string,
    limit: number,
    offset: number,
  ): Promise<[Reservation[], number]> {
    return this.reservationsRepo.findAndCount({
      where: { userId },
      order: { createdAt: 'DESC', id: 'ASC' },
      take: limit,
      skip: offset,
    });
  }

  async cancelForCaller(id: string, userId: string): Promise<Reservation> {
    return this.dataSource.transaction(async (manager) => {
      const reservation = await manager.findOne(Reservation, {
        where: { id, userId },
        lock: { mode: 'pessimistic_write' },
      });

      if (reservation === null) {
        throw new NotFoundException(RESERVATION_NOT_FOUND);
      }

      if (reservation.status !== ReservationStatus.Pending) {
        throw new ConflictException(
          'Only a pending reservation can be cancelled',
        );
      }

      await manager.increment(
        TicketType,
        { id: reservation.ticketTypeId },
        'quantityAvailable',
        reservation.quantity,
      );

      reservation.status = ReservationStatus.Cancelled;

      return manager.save(reservation);
    });
  }

  async confirmForCaller(
    id: string,
    userId: string,
  ): Promise<{ reservation: Reservation; payment: Payment }> {
    return this.dataSource.transaction(async (manager) => {
      const reservation = await manager.findOne(Reservation, {
        where: { id, userId },
        lock: { mode: 'pessimistic_write' },
      });

      if (reservation === null) {
        throw new NotFoundException(RESERVATION_NOT_FOUND);
      }

      if (reservation.status !== ReservationStatus.Pending) {
        throw new ConflictException(
          'Only a pending reservation can be confirmed',
        );
      }

      if (reservation.expiresAt.getTime() <= Date.now()) {
        throw new ConflictException('Reservation has expired');
      }

      const ticketType = await manager.findOneByOrFail(TicketType, {
        id: reservation.ticketTypeId,
      });

      const amountCredits = ticketType.priceCredits * reservation.quantity;

      // Guarded and atomic: the form Phase 4 will give the inventory decrement.
      const { affected } = await manager
        .createQueryBuilder()
        .update(User)
        .set({ credits: () => 'credits - :amount' })
        .where('id = :userId')
        .andWhere('credits >= :amount')
        .setParameters({ userId, amount: amountCredits })
        .execute();

      if (affected === 0) {
        throw new ConflictException('Not enough credits');
      }

      const payment = await manager.save(
        manager.create(Payment, {
          reservationId: reservation.id,
          userId,
          amountCredits,
        }),
      );

      reservation.status = ReservationStatus.Confirmed;

      return { reservation: await manager.save(reservation), payment };
    });
  }

  private async scheduleExpiry(reservation: Reservation): Promise<void> {
    let timer: NodeJS.Timeout | undefined;

    // ioredis holds commands while Redis is down, so add() alone never settles.
    const timedOut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(`queue.add timed out after ${QUEUE_ADD_TIMEOUT_MS} ms`),
          ),
        QUEUE_ADD_TIMEOUT_MS,
      );
    });

    try {
      await Promise.race([
        this.expiryQueue.add(
          EXPIRE_RESERVATION,
          { reservationId: reservation.id },
          {
            jobId: `expire-${reservation.id}`,
            delay: Math.max(0, reservation.expiresAt.getTime() - Date.now()),
            priority: EXPIRY_PRIORITY,
          },
        ),
        timedOut,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async expireIfDue(id: string): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const { affected } = await manager
        .createQueryBuilder()
        .update(Reservation)
        .set({ status: ReservationStatus.Expired })
        .where('id = :id')
        .andWhere('status = :pending')
        .andWhere('expires_at <= now()')
        .setParameters({
          id,
          pending: ReservationStatus.Pending,
        })
        .execute();

      if (affected !== 1) {
        return false;
      }

      const reservation = await manager.findOneByOrFail(Reservation, {
        id,
      });

      await manager.increment(
        TicketType,
        { id: reservation.ticketTypeId },
        'quantityAvailable',
        reservation.quantity,
      );

      return true;
    });
  }

  async sweepExpired(limit = 100): Promise<number> {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError('limit must be a positive integer');
    }

    const due = await this.reservationsRepo.find({
      where: {
        status: ReservationStatus.Pending,
        expiresAt: LessThanOrEqual(new Date()),
      },
      select: { id: true },
      order: { expiresAt: 'ASC', id: 'ASC' },
      take: limit,
    });

    let expired = 0;

    for (const reservation of due) {
      try {
        if (await this.expireIfDue(reservation.id)) {
          expired += 1;
        }
      } catch (error: unknown) {
        // One bad row must not stop the batch; the next sweep retries it.
        this.logger.error(
          `Could not expire reservation ${reservation.id}`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }

    return expired;
  }
}
