import {
  Body,
  Controller,
  Param,
  ParseUUIDPipe,
  Patch,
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
import { UpdateTicketTypeDto } from './dto/ticket-type.dto.js';
import { TicketTypeService } from './ticket-type.service.js';

@Controller('ticket-types')
@UseGuards(JwtAuthGuard, RolesGuard)
export class TicketTypeController {
  constructor(private readonly ticketTypeService: TicketTypeService) {}

  @Patch(':id')
  @Roles(Role.Organizer, Role.Admin)
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() caller: AuthenticatedUser,
    @Body() updateTicketTypeDto: UpdateTicketTypeDto,
  ): Promise<TicketTypeResponse> {
    return toTicketTypeResponse(
      await this.ticketTypeService.updateForCaller(
        id,
        caller,
        updateTicketTypeDto,
      ),
    );
  }
}
