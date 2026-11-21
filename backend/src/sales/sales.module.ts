import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { Reservation } from '../reservation/reservation.entity.js';
import { EventSalesController } from './event-sales.controller.js';
import { EventSalesService } from './event-sales.service.js';
import { TicketTypeSales } from './ticket-type-sales.entity.js';

// Read side of the sales model; TicketSalesModule feeds it. AuthModule: @UseGuards builds guards here.
@Module({
  imports: [TypeOrmModule.forFeature([TicketTypeSales, Reservation]), AuthModule],
  controllers: [EventSalesController],
  providers: [EventSalesService],
})
export class SalesModule {}
