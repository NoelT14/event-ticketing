import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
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
import type { AuthenticatedUser } from '../auth/authenticated-request.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { UpdateOrganizationDto } from './dto/update-organization.dto.js';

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

  @Get(':id')
  @Roles(Role.Admin, Role.Organizer)
  async findForCaller(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() caller: AuthenticatedUser,
  ): Promise<OrganizationResponse> {
    return toOrganizationResponse(
      await this.organizationService.findForCaller(id, caller),
    );
  }

  @Patch(':id')
  @Roles(Role.Admin, Role.Organizer)
  async renameForCaller(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() caller: AuthenticatedUser,
    @Body() updateOrganizationDto: UpdateOrganizationDto,
  ): Promise<OrganizationResponse> {
    return toOrganizationResponse(
      await this.organizationService.renameForCaller(
        id,
        caller,
        updateOrganizationDto.name,
      ),
    );
  }
}
