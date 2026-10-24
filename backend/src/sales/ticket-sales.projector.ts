import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { isUniqueViolation } from '../database/postgres-error.js';
import {
  type EventEnvelope,
  PoisonMessageError,
  unsupportedVersion,
  validatePayload,
} from '../kafka/event-envelope.js';
import { InboxEntry } from '../kafka/inbox-entry.entity.js';
import { KafkaEventConsumer } from '../kafka/kafka-event-consumer.js';
import { KafkaService } from '../kafka/kafka.service.js';
import { DomainEvent } from '../outbox/domain-events.js';
import {
  PaymentCompletedV1,
  PaymentCompletedV2,
} from '../outbox/event-schemas.js';
import { Reservation } from '../reservation/reservation.entity.js';

interface Sale {
  ticketTypeId: string;
  quantity: number;
  amountCredits: number;
}

@Injectable()
export class TicketSalesProjector extends KafkaEventConsumer {
  protected readonly groupName = 'ticket-sales';

  constructor(
    kafka: KafkaService,
    private readonly dataSource: DataSource,
    @InjectRepository(Reservation)
    private readonly reservations: Repository<Reservation>,
  ) {
    super(kafka);
  }

  async handle(envelope: EventEnvelope): Promise<void> {
    if (envelope.eventType !== DomainEvent.PaymentCompleted) {
      return;
    }

    const sale = await this.toSale(envelope);

    try {
      // One transaction: the inbox row and the effect commit together or not at all.
      await this.dataSource.transaction(async (manager) => {
        await manager.insert(InboxEntry, {
          consumer: this.groupName,
          eventId: envelope.eventId,
        });

        // Raw SQL: an upsert that adds to the stored counts, which the query builder cannot express.
        await manager.query(
          `INSERT INTO ticket_type_sales (ticket_type_id, tickets_sold, credits_earned)
           VALUES ($1, $2, $3)
           ON CONFLICT (ticket_type_id) DO UPDATE
              SET tickets_sold = ticket_type_sales.tickets_sold + EXCLUDED.tickets_sold,
                  credits_earned = ticket_type_sales.credits_earned + EXCLUDED.credits_earned,
                  updated_at = now()`,
          [sale.ticketTypeId, sale.quantity, sale.amountCredits],
        );
      });
    } catch (error: unknown) {
      // Already applied: a redelivery, not a failure.
      if (isUniqueViolation(error, 'inbox_pkey')) {
        return;
      }

      throw error;
    }
  }

  // v2 carries what the projection needs; a v1 message is upcast from the reservation it names.
  private async toSale(envelope: EventEnvelope): Promise<Sale> {
    if (envelope.version === 2) {
      const payload = validatePayload(envelope, PaymentCompletedV2);

      return {
        ticketTypeId: payload.ticketTypeId,
        quantity: payload.quantity,
        amountCredits: payload.amountCredits,
      };
    }

    if (envelope.version === 1) {
      const payload = validatePayload(envelope, PaymentCompletedV1);
      const reservation = await this.reservations.findOneBy({
        id: payload.reservationId,
      });

      if (reservation === null) {
        throw new PoisonMessageError(
          `Reservation ${payload.reservationId} not found for a v1 payment`,
        );
      }

      return {
        ticketTypeId: reservation.ticketTypeId,
        quantity: reservation.quantity,
        amountCredits: payload.amountCredits,
      };
    }

    throw unsupportedVersion(envelope);
  }
}
