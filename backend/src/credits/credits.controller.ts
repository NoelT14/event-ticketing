import {
  Body,
  Controller,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { UsersService } from '../users/users.service.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { Role } from '../users/role.js';
import { GrantCreditsDto } from './dto/grant-credit.dto.js';
import { toUserResponse, UserResponse } from '../auth/dto/user.response.js';

@Controller('users/:userId/credits')
@UseGuards(JwtAuthGuard, RolesGuard)
export class CreditsController {
  constructor(private readonly usersService: UsersService) {}

  @Post()
  @Roles(Role.Admin)
  async grantCredits(
    @Param('userId', ParseUUIDPipe) id: string,
    @Body() grantDto: GrantCreditsDto,
  ): Promise<UserResponse> {
    return toUserResponse(
      await this.usersService.grantCredits(id, grantDto.amount),
    );
  }
}
