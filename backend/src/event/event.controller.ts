import {
  Body,
  Controller,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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

@Controller('events')
@UseGuards(JwtAuthGuard, RolesGuard)
export class EventController {
  constructor(private readonly eventService: EventService) {}

  @Patch(':id')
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
