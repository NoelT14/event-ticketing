import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  UseGuards,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/authenticated-request.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { Role } from '../users/role.js';
import type { EventSalesResponse } from './dto/event-sales-response.dto.js';
import { EventSalesService } from './event-sales.service.js';

@Controller('events/:eventId/sales')
@UseGuards(JwtAuthGuard, RolesGuard)
export class EventSalesController {
  constructor(private readonly eventSalesService: EventSalesService) {}

  // From the Kafka-fed read model: a payment shows up seconds later, not at once.
  @Get()
  @Roles(Role.Organizer, Role.Admin)
  async show(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser() caller: AuthenticatedUser,
  ): Promise<EventSalesResponse> {
    return this.eventSalesService.forCaller(eventId, caller);
  }
}
