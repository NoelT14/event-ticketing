import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { appConfig } from '../config/app.config.js';
import { Reservation } from './reservation.entity.js';
import { CreateReservationDto } from './dto/reservation.dto.js';
import { TicketType } from '../ticket-type/ticket-type.entity.js';
import { EventStatus } from '../event/events-status.js';
import { ReservationStatus } from './reservation-status.js';
import { User } from '../users/user.entity.js';
import { Payment } from '../payment/payment.entity.js';

const RESERVATION_NOT_FOUND = 'Reservation not found';
const TICKET_TYPE_NOT_FOUND = 'Ticket type not found';



@Injectable()
export class ReservationService {

    constructor(
        @InjectRepository(Reservation)
        private readonly reservationsRepo: Repository<Reservation>,
        private readonly dataSource: DataSource,
        @Inject(appConfig.KEY)
        private readonly appConfiguration: ConfigType<typeof appConfig>,
    ) { }

    async createForCaller(userId: string, dto: CreateReservationDto): Promise<Reservation> {

        return this.dataSource.transaction(async (manager) => {
            const ticketType = await manager.findOne(TicketType, {
                where: {
                    id: dto.ticketTypeId,
                    event: { status: EventStatus.Published }
                }
            })

            if (ticketType === null) {
                throw new NotFoundException(TICKET_TYPE_NOT_FOUND);
            }

            await manager.decrement(
                TicketType,
                { id: ticketType.id },
                'quantityAvailable',
                dto.quantity
            )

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
                })
            )
        })
    }


    async listForCaller(userId: string, limit: number, offset: number): Promise<[Reservation[], number]> {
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
                lock: { mode: 'pessimistic_write' }
            })

            if (reservation === null) {
                throw new NotFoundException(RESERVATION_NOT_FOUND)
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
                reservation.quantity
            )

            reservation.status = ReservationStatus.Cancelled

            return manager.save(reservation)
        })
    }


    async confirmForCaller(
        id: string,
        userId: string
    ): Promise<{ reservation: Reservation; payment: Payment }> {

        return this.dataSource.transaction(async (manager) => {
            const reservation = await manager.findOne(Reservation, {
                where: { id, userId },
                lock: { mode: 'pessimistic_write' }
            })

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
                id: reservation.ticketTypeId
            })

            const amountCredits = ticketType.priceCredits * reservation.quantity

            const { affected } = await manager
                .createQueryBuilder()
                .update(User)
                .set({ credits: () => 'credits - :amount' })
                .where('id = :userId')
                .andWhere('credits >= :amount')
                .setParameters({ userId, amount: amountCredits })
                .execute()

            if (affected === 0) {
                throw new ConflictException('Not enough credits')
            }

            const payment = await manager.save(
                manager.create(Payment, {
                    reservationId: reservation.id,
                    userId,
                    amountCredits,
                })
            )

            reservation.status = ReservationStatus.Confirmed;

            return { reservation: await manager.save(reservation), payment }
        })
    }


}
