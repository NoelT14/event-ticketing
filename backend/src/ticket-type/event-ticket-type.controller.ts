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
  type TicketTypeResponse,
  toTicketTypeResponse,
} from './dto/ticket-type-response.dto.js';
import { CreateTicketTypeDto } from './dto/ticket-type.dto.js';
import { TicketTypeService } from './ticket-type.service.js';

// Adding a tier happens within an event, so the event is in the URL.
@Controller('events/:eventId/ticket-types')
@UseGuards(JwtAuthGuard, RolesGuard)
export class EventTicketTypeController {
  constructor(private readonly ticketTypeService: TicketTypeService) {}

  @Post()
  @Roles(Role.Organizer, Role.Admin)
  async create(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser() caller: AuthenticatedUser,
    @Body() createTicketTypeDto: CreateTicketTypeDto,
  ): Promise<TicketTypeResponse> {
    return toTicketTypeResponse(
      await this.ticketTypeService.createForEvent(
        eventId,
        caller,
        createTicketTypeDto,
      ),
    );
  }
}
