import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { IssuedAccessToken } from './access-token.service.js';
import { AuthService } from './auth.service.js';
import { CurrentUserId } from './current-user-id.decorator.js';
import { StrictRateLimit } from '../rate-limit/strict-rate-limit.decorator.js';
import { LoginDto } from './dto/login.dto.js';
import { RegisterDto } from './dto/register.dto.js';
import type { UserResponse } from './dto/user.response.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import {
  clearRefreshCookie,
  readRefreshCookie,
  setRefreshCookie,
} from './refresh-cookie.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) { }

  @Post('register')
  @StrictRateLimit()
  async register(@Body() registerDto: RegisterDto): Promise<UserResponse> {
    return this.authService.register(registerDto);
  }

  // 200, not Nest's default 201: login creates nothing.
  @Post('login')
  @StrictRateLimit()
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() loginDto: LoginDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<IssuedAccessToken> {
    const session = await this.authService.login(loginDto);

    setRefreshCookie(response, session.refreshToken);

    return session.accessToken;
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<IssuedAccessToken> {
    const session = await this.authService.refresh(readRefreshCookie(request));

    setRefreshCookie(response, session.refreshToken);

    return session.accessToken;
  }

  // Idempotent: 204 whether or not a usable cookie arrived.
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.authService.logout(readRefreshCookie(request));

    clearRefreshCookie(response);
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  async me(@CurrentUserId() userId: string): Promise<UserResponse> {
    return this.authService.me(userId);
  }
}
