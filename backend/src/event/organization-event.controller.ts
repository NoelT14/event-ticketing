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
import type { AuthenticatedUser } from '../auth/authenticated-request.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { Role } from '../users/role.js';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto.js';
import { type Paginated, paginated } from '../common/types/paginated.js';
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

  // Drafts included, which is why this is not the public GET /events.
  @Get()
  @Roles(Role.Organizer, Role.Admin)
  async list(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @CurrentUser() caller: AuthenticatedUser,
    @Query() query: PaginationQueryDto,
  ): Promise<Paginated<EventResponse>> {
    const [events, total] = await this.eventService.listForOrganization(
      organizationId,
      caller,
      query.limit,
      query.offset,
    );

    return paginated(events.map(toEventResponse), total, query);
  }
}
