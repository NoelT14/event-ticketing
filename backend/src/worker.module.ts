import { Module } from '@nestjs/common';
import { PasswordResetWorkerModule } from './auth/password-reset-worker.module.js';
import { CoreModule } from './core.module.js';
import { OutboxRelayModule } from './outbox/outbox-relay.module.js';
import { MaintenanceModule } from './queue/maintenance.module.js';
import { ReservationExpiryModule } from './reservation/reservation-expiry.module.js';
import { TicketSalesModule } from './sales/ticket-sales.module.js';

// Every BullMQ worker, job schedule, Kafka consumer and the outbox relay. No HTTP server.
@Module({
  imports: [
    CoreModule,
    MaintenanceModule,
    OutboxRelayModule,
    ReservationExpiryModule,
    TicketSalesModule,
    PasswordResetWorkerModule,
  ],
})
export class WorkerModule {}
