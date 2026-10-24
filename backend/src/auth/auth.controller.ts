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
import { ConfirmPasswordResetDto } from './dto/confirm-password-reset.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { RegisterDto } from './dto/register.dto.js';
import { RequestPasswordResetDto } from './dto/request-password-reset.dto.js';
import type { UserResponse } from './dto/user.response.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PasswordResetService } from './password-reset.service.js';
import {
  clearRefreshCookie,
  readRefreshCookie,
  setRefreshCookie,
} from './refresh-cookie.js';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly passwordResetService: PasswordResetService,
  ) { }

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

  // 202 for every address, known or not: the answer never reveals an account.
  @Post('password-reset')
  @StrictRateLimit()
  @HttpCode(HttpStatus.ACCEPTED)
  async requestPasswordReset(
    @Body() requestDto: RequestPasswordResetDto,
  ): Promise<void> {
    await this.passwordResetService.request(requestDto.email);
  }

  @Post('password-reset/confirm')
  @StrictRateLimit()
  @HttpCode(HttpStatus.NO_CONTENT)
  async confirmPasswordReset(
    @Body() confirmDto: ConfirmPasswordResetDto,
  ): Promise<void> {
    await this.passwordResetService.confirm(
      confirmDto.token,
      confirmDto.password,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  async me(@CurrentUserId() userId: string): Promise<UserResponse> {
    return this.authService.me(userId);
  }
}
