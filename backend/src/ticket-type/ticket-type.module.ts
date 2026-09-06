import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { EventModule } from '../event/event.module.js';
import { EventTicketTypeController } from './event-ticket-type.controller.js';
import { TicketType } from './ticket-type.entity.js';
import { TicketTypeController } from './ticket-type.controller.js';
import { TicketTypeService } from './ticket-type.service.js';

// AuthModule because @UseGuards builds the guards in this module's injector.
// EventModule for EventService.findforCaller.
@Module({
  imports: [TypeOrmModule.forFeature([TicketType]), AuthModule, EventModule],
  controllers: [EventTicketTypeController, TicketTypeController],
  providers: [TicketTypeService],
  exports: [TicketTypeService],
})
export class TicketTypeModule {}
