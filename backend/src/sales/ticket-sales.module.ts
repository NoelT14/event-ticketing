import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { InboxEntry } from '../kafka/inbox-entry.entity.js';
import { KafkaModule } from '../kafka/kafka.module.js';
import { Reservation } from '../reservation/reservation.entity.js';
import { TicketTypeSales } from './ticket-type-sales.entity.js';
import { TicketSalesProjector } from './ticket-sales.projector.js';

// The write side of the sales read model, fed from Kafka; SalesModule is the read side.
@Module({
  imports: [
    TypeOrmModule.forFeature([TicketTypeSales, InboxEntry, Reservation]),
    KafkaModule,
  ],
  providers: [TicketSalesProjector],
})
export class TicketSalesModule {}
