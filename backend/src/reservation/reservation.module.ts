import { Module } from '@nestjs/common';
import { ReservationService } from './reservation.service.js';
import { ReservationController } from './reservation.controller.js';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { appConfig } from '../config/app.config.js';
import { TicketType } from '../ticket-type/ticket-type.entity.js';
import { Reservation } from './reservation.entity.js';


@Module({
  imports: [
    TypeOrmModule.forFeature([Reservation, TicketType]),
    ConfigModule.forFeature(appConfig),
    AuthModule,
  ],
  controllers: [ReservationController],
  providers: [ReservationService],
  exports: [ReservationService],
})
export class ReservationModule { }
