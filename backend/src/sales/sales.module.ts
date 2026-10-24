import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { InboxEntry } from '../kafka/inbox-entry.entity.js';
import { KafkaModule } from '../kafka/kafka.module.js';
import { Reservation } from '../reservation/reservation.entity.js';
import { TicketTypeSales } from './ticket-type-sales.entity.js';
import { TicketSalesProjector } from './ticket-sales.projector.js';

// A read model fed from Kafka. Nothing reads it yet; its job here is the inbox.
@Module({
  imports: [
    TypeOrmModule.forFeature([TicketTypeSales, InboxEntry, Reservation]),
    KafkaModule,
  ],
  providers: [TicketSalesProjector],
})
export class SalesModule {}
