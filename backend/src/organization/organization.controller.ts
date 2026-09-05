import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { Role } from '../users/role.js';
import { AssignOrganizerDto } from './dto/assign-organizer.dto.js';
import { CreateOrganizationDto } from './dto/create-organization.dto.js';
import {
  type OrganizationResponse,
  toOrganizationResponse,
} from './dto/organization-response.js';
import { OrganizationService } from './organization.service.js';

// Guard order is load-bearing: RolesGuard needs the identity JwtAuthGuard sets.
@Controller('organizations')
@UseGuards(JwtAuthGuard, RolesGuard)
export class OrganizationController {
  constructor(private readonly organizationService: OrganizationService) {}

  @Post()
  @Roles(Role.Admin)
  async create(
    @Body() createOrganizationDto: CreateOrganizationDto,
  ): Promise<OrganizationResponse> {
    const organization = await this.organizationService.create(
      createOrganizationDto.name,
    );

    return toOrganizationResponse(organization);
  }

  // ParseUUIDPipe so a malformed id is a 400, not a 500 from a failed uuid cast.
  @Post(':id/organizers')
  @Roles(Role.Admin)
  @HttpCode(HttpStatus.NO_CONTENT)
  async assignOrganizer(
    @Param('id', ParseUUIDPipe) organizationId: string,
    @Body() assignOrganizerDto: AssignOrganizerDto,
  ): Promise<void> {
    await this.organizationService.assignOrganizer(
      organizationId,
      assignOrganizerDto.userId,
    );
  }
}
