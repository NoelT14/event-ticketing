import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { EventService } from './event.service.js';
import type { AuthenticatedUser } from '../auth/authenticated-request.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { Roles } from '../auth/roles.decorator.js';
import { Role } from '../users/role.js';
import { EventResponse, toEventResponse } from './dto/event-response.dto.js';
import { UpdateEventDto } from './dto/event.dto.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { paginated, Paginated } from '../common/types/paginated.js';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto.js';
import {
  EventDetailsResponse,
  toEventDetailsReponse,
} from './dto/event-details-response.dto.js';

@Controller('events')
export class EventController {
  constructor(private readonly eventService: EventService) {}

  @Get()
  async list(
    @Query() dto: PaginationQueryDto,
  ): Promise<Paginated<EventResponse>> {
    const [events, total] = await this.eventService.listPublished(
      dto.limit,
      dto.offset,
    );

    return paginated(events.map(toEventResponse), total, dto);
  }

  @Get(':id')
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<EventDetailsResponse> {
    const event = await this.eventService.findPublishedById(id);

    return toEventDetailsReponse(
      event,
      await this.eventService.listTicketTypes(event.id),
    );
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.Organizer, Role.Admin)
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() caller: AuthenticatedUser,
    @Body() updateEventDto: UpdateEventDto,
  ): Promise<EventResponse> {
    return toEventResponse(
      await this.eventService.updateForCaller(id, caller, updateEventDto),
    );
  }

  @Post(':id/publish')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.Organizer, Role.Admin)
  async publish(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() caller: AuthenticatedUser,
  ): Promise<EventResponse> {
    return toEventResponse(
      await this.eventService.publishForCaller(id, caller),
    );
  }
}
