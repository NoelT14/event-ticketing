import {
  Body,
  Controller,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/authenticated-request.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { Role } from '../users/role.js';
import {
  type EventResponse,
  toEventResponse,
} from './dto/event-response.dto.js';
import { CreateEventDto } from './dto/event.dto.js';
import { EventService } from './event.service.js';

// Creating an event happens within a venue, so the venue is in the URL and is
// never accepted from the body.
@Controller('organizations/:organizationId/events')
@UseGuards(JwtAuthGuard, RolesGuard)
export class OrganizationEventController {
  constructor(private readonly eventService: EventService) {}

  @Post()
  @Roles(Role.Organizer, Role.Admin)
  async create(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @CurrentUser() caller: AuthenticatedUser,
    @Body() createEventDto: CreateEventDto,
  ): Promise<EventResponse> {
    return toEventResponse(
      await this.eventService.createForOganizer(
        createEventDto,
        caller,
        organizationId,
      ),
    );
  }
}
