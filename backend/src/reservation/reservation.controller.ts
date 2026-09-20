import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUserId } from '../auth/current-user-id.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto.js';
import { paginated, type Paginated } from '../common/types/paginated.js';
import {
  type ConfirmationResponse,
  toConfirmationResponse,
} from '../payment/dto/confirmation-response.dto.js';
import { CreateReservationDto } from './dto/reservation.dto.js';
import {
  type ReservationResponse,
  toReservationResponse,
} from './dto/reservation-response.dto.js';
import { ReservationService } from './reservation.service.js';


@Controller('reservations')
@UseGuards(JwtAuthGuard)
export class ReservationController {
  constructor(private readonly reservationService: ReservationService) { }

  @Post()
  async create(
    @CurrentUserId() userId: string,
    @Body() dto: CreateReservationDto,
  ): Promise<ReservationResponse> {
    return toReservationResponse(
      await this.reservationService.createForCaller(userId, dto),
    );
  }

  @Get()
  async list(
    @CurrentUserId() userId: string,
    @Query() query: PaginationQueryDto,
  ): Promise<Paginated<ReservationResponse>> {
    const [reservations, total] = await this.reservationService.listForCaller(
      userId,
      query.limit,
      query.offset,
    );

    return paginated(reservations.map(toReservationResponse), total, query);
  }

  @Post(':id/cancel')
  async cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUserId() userId: string,
  ): Promise<ReservationResponse> {
    return toReservationResponse(
      await this.reservationService.cancelForCaller(id, userId),
    );
  }

  @Post(':id/confirm')
  async confirm(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUserId() userId: string,
  ): Promise<ConfirmationResponse> {
    const { reservation, payment } =
      await this.reservationService.confirmForCaller(id, userId);

    return toConfirmationResponse(reservation, payment);
  }
}
