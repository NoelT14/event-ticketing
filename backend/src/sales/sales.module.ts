import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { InboxEntry } from '../kafka/inbox-entry.entity.js';
import { KafkaModule } from '../kafka/kafka.module.js';
import { Reservation } from '../reservation/reservation.entity.js';
import { EventSalesController } from './event-sales.controller.js';
import { EventSalesService } from './event-sales.service.js';
import { TicketTypeSales } from './ticket-type-sales.entity.js';
import { TicketSalesProjector } from './ticket-sales.projector.js';

// A read model fed from Kafka, read by organizers. AuthModule because @UseGuards builds the guards here.
@Module({
  imports: [
    TypeOrmModule.forFeature([TicketTypeSales, InboxEntry, Reservation]),
    KafkaModule,
    AuthModule,
  ],
  controllers: [EventSalesController],
  providers: [TicketSalesProjector, EventSalesService],
})
export class SalesModule {}
